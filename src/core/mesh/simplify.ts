/**
 * Mesh simplification by Quadric Error Metric edge collapse (Garland & Heckbert, 1997).
 *
 * Every vertex carries a quadric: the (area weighted) sum of squared distances to the planes of
 * the faces around it in the source mesh. Collapsing an edge adds the two quadrics together, so
 * the error introduced by earlier collapses is carried forward instead of forgotten, and the cost
 * of a collapse is that merged quadric evaluated at the new vertex position. Edges are collapsed
 * cheapest first from a binary heap until the triangle budget is met.
 *
 * Input and output are flat triangle soups (9 floats per triangle, no index buffer), so the mesh
 * is welded first to recover connectivity, and un-welded again on the way out.
 */

export interface SimplifyOptions {
  /** Target triangle count. Wins over `ratio` when both are given. */
  targetTriangles?: number;
  /** Fraction of the source triangles to keep, 0..1 (default 0.25). */
  ratio?: number;
  /** Keep open boundary edges in place (default true). */
  preserveBoundary?: boolean;
}

export interface SimplifyResult {
  positions: Float32Array;
  triangles: number;
  sourceTriangles: number;
  /** Largest distance from a source vertex to the simplified surface, metres (approximate, sampled). */
  maxError: number;
}

/**
 * Vertices closer than this fraction of the bounding-box diagonal are welded together. Loose
 * enough to merge the float32 noise that STL exporters leave on shared corners, tight enough
 * never to merge genuinely distinct features.
 */
const WELD_TOLERANCE = 1e-6;
/**
 * Weight of the virtual planes that pin open boundary edges, relative to the face planes. Large
 * enough that sliding a boundary vertex off its edge line costs far more than any interior
 * collapse, so the outline only moves once nothing else is left to remove.
 */
const BOUNDARY_WEIGHT = 1000;
/** A surviving face may not rotate by more than about 78 degrees, which catches fold-overs. */
const MIN_NORMAL_DOT = 0.2;
/**
 * Faces whose quality (twice the area over the summed squared edge lengths; 0.29 for an
 * equilateral triangle) would fall below this are treated as degenerate and the collapse is
 * refused, unless the face was already that thin before the move.
 */
const MIN_FACE_QUALITY = 1e-7;
/** A solved optimum further than this many edge lengths from the edge midpoint is not trusted. */
const MAX_OPTIMUM_REACH = 2;
/**
 * Relative determinant below which the 3x3 quadric system counts as singular (flat or
 * cylindrical neighbourhoods), and the position is picked from the endpoints and midpoint.
 */
const SINGULAR_DETERMINANT = 1e-12;
/**
 * Tiny cost proportional to edge length^4 (the same units as an area-weighted quadric). Flat
 * regions have zero quadric cost everywhere; this makes short edges go first there, which keeps
 * the triangles better shaped, while being negligible against real curvature error.
 */
const LENGTH_TIE_BREAK = 1e-10;
/** Rescans of all edges allowed when the heap runs dry before the target is reached. */
const MAX_PASSES = 4;
/** Source vertices sampled when measuring the error of the result. */
const ERROR_SAMPLES = 2000;

/**
 * Simplify a triangle soup to roughly `targetTriangles` (or `ratio` of the source) triangles.
 * Closed, manifold input stays closed: collapses that would pinch the surface, fold a face over
 * or create a sliver are refused, so the result can land slightly above the target on meshes that
 * cannot be reduced further without breaking.
 */
export function simplifyMesh(positions: Float32Array, opts: SimplifyOptions = {}): SimplifyResult {
  const sourceTriangles = Math.floor(positions.length / 9);
  const target = resolveTarget(sourceTriangles, opts);
  if (sourceTriangles < 8 || sourceTriangles <= target) {
    return {
      positions: positions.slice(),
      triangles: sourceTriangles,
      sourceTriangles,
      maxError: 0,
    };
  }
  const welded = weld(positions, sourceTriangles);
  const simplifier = new Simplifier(welded, opts.preserveBoundary ?? true);
  simplifier.run(target);
  const out = simplifier.output();
  return {
    positions: out,
    triangles: out.length / 9,
    sourceTriangles,
    maxError: simplifier.measureError(positions, welded.cornerVertex),
  };
}

/**
 * The explicit triangle count wins over the ratio. Never aim below four triangles: that is the
 * smallest closed surface, and the manifold checks cannot always stop a collapse below it.
 */
function resolveTarget(sourceTriangles: number, opts: SimplifyOptions): number {
  let target: number;
  if (opts.targetTriangles !== undefined && Number.isFinite(opts.targetTriangles)) {
    target = Math.floor(opts.targetTriangles);
  } else {
    const ratio = Math.min(1, Math.max(0, opts.ratio ?? 0.25));
    target = Math.round(sourceTriangles * ratio);
  }
  return Math.max(4, target);
}

interface WeldedMesh {
  /** xyz per welded vertex. */
  pos: Float64Array;
  vertexCount: number;
  /** Three welded vertex ids per surviving triangle, in the source winding. */
  tris: Int32Array;
  triangleCount: number;
  /** Welded vertex id of every source corner, used to measure the error afterwards. */
  cornerVertex: Int32Array;
}

/**
 * Merge coincident corners into shared vertices. Keys are integer grid cells relative to the
 * bounding-box minimum (so they stay small enough for 32-bit maths wherever the part sits), held
 * in an open-addressing hash table: much faster than string keys at hundreds of thousands of
 * corners. Triangles that collapse onto themselves are dropped.
 */
function weld(positions: Float32Array, triangleCount: number): WeldedMesh {
  const corners = triangleCount * 3;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let c = 0; c < corners; c++) {
    const o = c * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];
    if (x < minX) {
      minX = x;
    }
    if (x > maxX) {
      maxX = x;
    }
    if (y < minY) {
      minY = y;
    }
    if (y > maxY) {
      maxY = y;
    }
    if (z < minZ) {
      minZ = z;
    }
    if (z > maxZ) {
      maxZ = z;
    }
  }
  const diagonal = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  const inverseStep = diagonal > 0 ? 1 / (diagonal * WELD_TOLERANCE) : 1;

  let capacity = 16;
  while (capacity < corners * 2) {
    capacity <<= 1;
  }
  const mask = capacity - 1;
  const table = new Int32Array(capacity).fill(-1);
  const keys = new Int32Array(corners * 3);
  const pos = new Float64Array(corners * 3);
  const cornerVertex = new Int32Array(corners);
  let vertexCount = 0;
  for (let c = 0; c < corners; c++) {
    const o = c * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];
    const ix = Math.round((x - minX) * inverseStep);
    const iy = Math.round((y - minY) * inverseStep);
    const iz = Math.round((z - minZ) * inverseStep);
    let slot = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
    let id: number;
    for (;;) {
      const existing = table[slot];
      if (existing < 0) {
        id = vertexCount++;
        table[slot] = id;
        keys[id * 3] = ix;
        keys[id * 3 + 1] = iy;
        keys[id * 3 + 2] = iz;
        pos[id * 3] = x;
        pos[id * 3 + 1] = y;
        pos[id * 3 + 2] = z;
        break;
      }
      const k = existing * 3;
      if (keys[k] === ix && keys[k + 1] === iy && keys[k + 2] === iz) {
        id = existing;
        break;
      }
      slot = (slot + 1) & mask;
    }
    cornerVertex[c] = id;
  }

  const tris = new Int32Array(corners);
  let kept = 0;
  for (let t = 0; t < triangleCount; t++) {
    const a = cornerVertex[t * 3];
    const b = cornerVertex[t * 3 + 1];
    const c = cornerVertex[t * 3 + 2];
    if (a === b || b === c || a === c) {
      continue;
    }
    tris[kept * 3] = a;
    tris[kept * 3 + 1] = b;
    tris[kept * 3 + 2] = c;
    kept++;
  }
  return {
    pos: pos.slice(0, vertexCount * 3),
    vertexCount,
    tris: tris.slice(0, kept * 3),
    triangleCount: kept,
    cornerVertex,
  };
}

/**
 * Binary min-heap of candidate edge collapses, stored as parallel typed arrays so that a million
 * entries cost a few tens of megabytes and no garbage. Entries are never updated in place: when a
 * vertex changes, fresh entries are pushed and the old ones are recognised as stale on pop by the
 * vertex version stamps they carry (lazy invalidation).
 */
class EdgeHeap {
  size = 0;
  private cost: Float64Array;
  private va: Int32Array;
  private vb: Int32Array;
  private sa: Int32Array;
  private sb: Int32Array;
  /** Fields of the entry most recently removed by `pop`. */
  topA = 0;
  topB = 0;
  topStampA = 0;
  topStampB = 0;

  constructor(capacity: number) {
    const cap = Math.max(16, capacity);
    this.cost = new Float64Array(cap);
    this.va = new Int32Array(cap);
    this.vb = new Int32Array(cap);
    this.sa = new Int32Array(cap);
    this.sb = new Int32Array(cap);
  }

  clear(): void {
    this.size = 0;
  }

  push(cost: number, a: number, b: number, stampA: number, stampB: number): void {
    if (this.size === this.cost.length) {
      this.grow();
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.cost[parent] <= cost) {
        break;
      }
      this.move(parent, i);
      i = parent;
    }
    this.cost[i] = cost;
    this.va[i] = a;
    this.vb[i] = b;
    this.sa[i] = stampA;
    this.sb[i] = stampB;
  }

  /** Remove the cheapest entry into the `top*` fields. */
  pop(): void {
    this.topA = this.va[0];
    this.topB = this.vb[0];
    this.topStampA = this.sa[0];
    this.topStampB = this.sb[0];
    const last = --this.size;
    if (last === 0) {
      return;
    }
    const cost = this.cost[last];
    const a = this.va[last];
    const b = this.vb[last];
    const stampA = this.sa[last];
    const stampB = this.sb[last];
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      if (left >= last) {
        break;
      }
      const right = left + 1;
      const child = right < last && this.cost[right] < this.cost[left] ? right : left;
      if (this.cost[child] >= cost) {
        break;
      }
      this.move(child, i);
      i = child;
    }
    this.cost[i] = cost;
    this.va[i] = a;
    this.vb[i] = b;
    this.sa[i] = stampA;
    this.sb[i] = stampB;
  }

  private move(from: number, to: number): void {
    this.cost[to] = this.cost[from];
    this.va[to] = this.va[from];
    this.vb[to] = this.vb[from];
    this.sa[to] = this.sa[from];
    this.sb[to] = this.sb[from];
  }

  private grow(): void {
    const cap = this.cost.length * 2;
    const cost = new Float64Array(cap);
    cost.set(this.cost);
    this.cost = cost;
    const va = new Int32Array(cap);
    va.set(this.va);
    this.va = va;
    const vb = new Int32Array(cap);
    vb.set(this.vb);
    this.vb = vb;
    const sa = new Int32Array(cap);
    sa.set(this.sa);
    this.sa = sa;
    const sb = new Int32Array(cap);
    sb.set(this.sb);
    this.sb = sb;
  }
}

/**
 * Collapse state for one welded mesh. Vertex-to-triangle adjacency is kept as plain arrays that
 * are cleaned lazily (dead triangles are filtered out whenever a list is read), which avoids
 * searching every neighbour's list on each collapse.
 */
class Simplifier {
  private readonly pos: Float64Array;
  /** Ten coefficients per vertex: xx, xy, xz, xd, yy, yz, yd, zz, zd, dd. */
  private readonly quadric: Float64Array;
  private readonly tris: Int32Array;
  private readonly triDead: Uint8Array;
  private readonly vertDead: Uint8Array;
  private readonly version: Int32Array;
  private readonly boundary: Uint8Array;
  /** Union-find parent: where each removed vertex ended up, for the error measurement. */
  private readonly mergedInto: Int32Array;
  private readonly adj: number[][];
  private readonly mark: Int32Array;
  private readonly mark2: Int32Array;
  private readonly triMark: Int32Array;
  private stamp = 0;
  private liveTriangles: number;
  private readonly heap: EdgeHeap;
  private readonly sum = new Float64Array(10);
  private readonly corner = new Float64Array(9);
  private readonly neighbours: number[] = [];
  private optX = 0;
  private optY = 0;
  private optZ = 0;

  constructor(mesh: WeldedMesh, preserveBoundary: boolean) {
    const nv = mesh.vertexCount;
    const nt = mesh.triangleCount;
    this.pos = mesh.pos.slice();
    this.tris = mesh.tris.slice();
    this.quadric = new Float64Array(nv * 10);
    this.triDead = new Uint8Array(nt);
    this.vertDead = new Uint8Array(nv);
    this.version = new Int32Array(nv);
    this.boundary = new Uint8Array(nv);
    this.mergedInto = new Int32Array(nv);
    for (let v = 0; v < nv; v++) {
      this.mergedInto[v] = v;
    }
    this.mark = new Int32Array(nv);
    this.mark2 = new Int32Array(nv);
    this.triMark = new Int32Array(nt);
    this.liveTriangles = nt;
    this.heap = new EdgeHeap(nt * 4);

    this.adj = new Array<number[]>(nv);
    for (let v = 0; v < nv; v++) {
      this.adj[v] = [];
    }
    for (let t = 0; t < nt; t++) {
      this.adj[this.tris[t * 3]].push(t);
      this.adj[this.tris[t * 3 + 1]].push(t);
      this.adj[this.tris[t * 3 + 2]].push(t);
    }
    this.addFaceQuadrics();
    this.findBoundary(preserveBoundary);
  }

  /** Collapse edges cheapest first until the live triangle count reaches `target`. */
  run(target: number): void {
    for (let pass = 0; pass < MAX_PASSES && this.liveTriangles > target; pass++) {
      this.heap.clear();
      this.pushAllEdges();
      let collapsed = 0;
      while (this.heap.size > 0 && this.liveTriangles > target) {
        this.heap.pop();
        const a = this.heap.topA;
        const b = this.heap.topB;
        if (this.vertDead[a] || this.vertDead[b]) {
          continue;
        }
        if (this.version[a] !== this.heap.topStampA || this.version[b] !== this.heap.topStampB) {
          continue;
        }
        this.optimise(a, b);
        if (!this.canCollapse(a, b, this.optX, this.optY, this.optZ)) {
          continue;
        }
        this.collapse(a, b, this.optX, this.optY, this.optZ);
        collapsed++;
      }
      // Refused collapses are dropped from the heap; a later pass retries them now that their
      // neighbourhoods have changed. Stop early once a pass makes no progress at all.
      if (collapsed === 0) {
        break;
      }
    }
  }

  /** Un-indexed soup of the live triangles, in their original winding. */
  output(): Float32Array {
    const out = new Float32Array(this.liveTriangles * 9);
    const P = this.pos;
    const T = this.tris;
    let o = 0;
    for (let t = 0; t < this.triDead.length; t++) {
      if (this.triDead[t]) {
        continue;
      }
      for (let k = 0; k < 3; k++) {
        const v = T[t * 3 + k] * 3;
        out[o++] = P[v];
        out[o++] = P[v + 1];
        out[o++] = P[v + 2];
      }
    }
    return out;
  }

  /**
   * Approximate Hausdorff distance from the source to the result. Each sampled source corner is
   * followed through the collapse history to the vertex it was merged into, and its distance is
   * taken to the triangles within two rings of that vertex. Cheap (no spatial index needed), and
   * because a collapse only ever moves geometry locally the nearest surface is almost always in
   * that neighbourhood; when it is not, the figure errs on the high side.
   */
  measureError(source: Float32Array, cornerVertex: Int32Array): number {
    const corners = cornerVertex.length;
    const step = Math.max(1, Math.floor(corners / ERROR_SAMPLES));
    let worst = 0;
    for (let c = 0; c < corners; c += step) {
      const v = this.find(cornerVertex[c]);
      const px = source[c * 3];
      const py = source[c * 3 + 1];
      const pz = source[c * 3 + 2];
      const stamp = ++this.stamp;
      let best = Infinity;
      const ring = this.collectNeighbours(v);
      const centres = [v, ...ring];
      for (const centre of centres) {
        for (const t of this.liveAdj(centre)) {
          if (this.triMark[t] === stamp) {
            continue;
          }
          this.triMark[t] = stamp;
          const d = this.distanceToTriangle(t, px, py, pz);
          if (d < best) {
            best = d;
          }
        }
      }
      if (best !== Infinity && best > worst) {
        worst = best;
      }
    }
    return Math.sqrt(worst);
  }

  private find(v: number): number {
    let root = v;
    while (this.mergedInto[root] !== root) {
      root = this.mergedInto[root];
    }
    while (this.mergedInto[v] !== root) {
      const next = this.mergedInto[v];
      this.mergedInto[v] = root;
      v = next;
    }
    return root;
  }

  /** Area-weighted plane quadric of every face, added to each of its three corners. */
  private addFaceQuadrics(): void {
    const P = this.pos;
    const T = this.tris;
    for (let t = 0; t < this.liveTriangles; t++) {
      const a = T[t * 3] * 3;
      const b = T[t * 3 + 1] * 3;
      const c = T[t * 3 + 2] * 3;
      const ux = P[b] - P[a];
      const uy = P[b + 1] - P[a + 1];
      const uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a];
      const vy = P[c + 1] - P[a + 1];
      const vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len === 0) {
        continue;
      }
      nx /= len;
      ny /= len;
      nz /= len;
      const d = -(nx * P[a] + ny * P[a + 1] + nz * P[a + 2]);
      const area = len / 2;
      for (let k = 0; k < 3; k++) {
        this.addPlane(T[t * 3 + k], nx, ny, nz, d, area);
      }
    }
  }

  /**
   * Mark vertices on open boundary edges (edges used by exactly one triangle). With
   * `preserveBoundary`, each boundary edge also adds a heavily weighted plane through the edge,
   * perpendicular to its face, to both endpoints: moving along the edge line stays free, so
   * collinear boundary vertices can still merge, but moving off it is expensive, and a corner
   * where two such planes meet is pinned outright.
   */
  private findBoundary(preserveBoundary: boolean): void {
    const T = this.tris;
    const P = this.pos;
    const count = new Int32Array(this.vertDead.length);
    const faceOf = new Int32Array(this.vertDead.length);
    for (let a = 0; a < this.adj.length; a++) {
      const list = this.adj[a];
      const stamp = ++this.stamp;
      for (const t of list) {
        for (let k = 0; k < 3; k++) {
          const x = T[t * 3 + k];
          if (x === a) {
            continue;
          }
          if (this.mark[x] !== stamp) {
            this.mark[x] = stamp;
            count[x] = 0;
            faceOf[x] = t;
          }
          count[x]++;
        }
      }
      for (const t of list) {
        for (let k = 0; k < 3; k++) {
          const x = T[t * 3 + k];
          if (x <= a || count[x] !== 1 || this.mark2[x] === stamp) {
            continue;
          }
          this.mark2[x] = stamp;
          this.boundary[a] = 1;
          this.boundary[x] = 1;
          if (!preserveBoundary) {
            continue;
          }
          const f = faceOf[x] * 3;
          const p0 = T[f] * 3;
          const p1 = T[f + 1] * 3;
          const p2 = T[f + 2] * 3;
          const ux = P[p1] - P[p0];
          const uy = P[p1 + 1] - P[p0 + 1];
          const uz = P[p1 + 2] - P[p0 + 2];
          const vx = P[p2] - P[p0];
          const vy = P[p2 + 1] - P[p0 + 1];
          const vz = P[p2 + 2] - P[p0 + 2];
          const fx = uy * vz - uz * vy;
          const fy = uz * vx - ux * vz;
          const fz = ux * vy - uy * vx;
          const ex = P[x * 3] - P[a * 3];
          const ey = P[x * 3 + 1] - P[a * 3 + 1];
          const ez = P[x * 3 + 2] - P[a * 3 + 2];
          let nx = ey * fz - ez * fy;
          let ny = ez * fx - ex * fz;
          let nz = ex * fy - ey * fx;
          const len = Math.hypot(nx, ny, nz);
          if (len === 0) {
            continue;
          }
          nx /= len;
          ny /= len;
          nz /= len;
          const d = -(nx * P[a * 3] + ny * P[a * 3 + 1] + nz * P[a * 3 + 2]);
          const weight = BOUNDARY_WEIGHT * (ex * ex + ey * ey + ez * ez);
          this.addPlane(a, nx, ny, nz, d, weight);
          this.addPlane(x, nx, ny, nz, d, weight);
        }
      }
    }
  }

  private addPlane(v: number, nx: number, ny: number, nz: number, d: number, w: number): void {
    const q = this.quadric;
    const o = v * 10;
    q[o] += w * nx * nx;
    q[o + 1] += w * nx * ny;
    q[o + 2] += w * nx * nz;
    q[o + 3] += w * nx * d;
    q[o + 4] += w * ny * ny;
    q[o + 5] += w * ny * nz;
    q[o + 6] += w * ny * d;
    q[o + 7] += w * nz * nz;
    q[o + 8] += w * nz * d;
    q[o + 9] += w * d * d;
  }

  /** Live triangles around `v`, compacting away dead ones on the way. */
  private liveAdj(v: number): number[] {
    const list = this.adj[v];
    let w = 0;
    for (let r = 0; r < list.length; r++) {
      const t = list[r];
      if (!this.triDead[t]) {
        list[w++] = t;
      }
    }
    list.length = w;
    return list;
  }

  /** Distinct vertices sharing a live triangle with `v`, in a reused scratch array. */
  private collectNeighbours(v: number): number[] {
    const out = this.neighbours;
    out.length = 0;
    const stamp = ++this.stamp;
    const T = this.tris;
    for (const t of this.liveAdj(v)) {
      for (let k = 0; k < 3; k++) {
        const x = T[t * 3 + k];
        if (x !== v && this.mark[x] !== stamp) {
          this.mark[x] = stamp;
          out.push(x);
        }
      }
    }
    return out;
  }

  private pushAllEdges(): void {
    for (let a = 0; a < this.adj.length; a++) {
      if (this.vertDead[a]) {
        continue;
      }
      for (const b of this.collectNeighbours(a)) {
        if (b > a) {
          this.pushEdge(a, b);
        }
      }
    }
  }

  private pushEdge(a: number, b: number): void {
    const cost = this.optimise(a, b);
    this.heap.push(cost, a, b, this.version[a], this.version[b]);
  }

  /**
   * Best position for the merged vertex of edge (a, b) and its cost, written to `opt*`. The
   * optimum solves the 3x3 system A v = -b of the summed quadric. When that system is singular
   * (all planes parallel, as on a flat patch, or sharing an axis, as on a cylinder) or the solution
   * lands implausibly far away, fall back to the cheapest of the two endpoints and the midpoint;
   * endpoints win ties, which keeps sharp corners where they were.
   */
  private optimise(a: number, b: number): number {
    const q = this.sum;
    const Q = this.quadric;
    const P = this.pos;
    const oa = a * 10;
    const ob = b * 10;
    for (let k = 0; k < 10; k++) {
      q[k] = Q[oa + k] + Q[ob + k];
    }
    const ax = P[a * 3];
    const ay = P[a * 3 + 1];
    const az = P[a * 3 + 2];
    const bx = P[b * 3];
    const by = P[b * 3 + 1];
    const bz = P[b * 3 + 2];
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const mz = (az + bz) / 2;
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2;
    const tieBreak = LENGTH_TIE_BREAK * len2 * len2;

    const m00 = q[0];
    const m01 = q[1];
    const m02 = q[2];
    const m11 = q[4];
    const m12 = q[5];
    const m22 = q[7];
    const c00 = m11 * m22 - m12 * m12;
    const c01 = m02 * m12 - m01 * m22;
    const c02 = m01 * m12 - m02 * m11;
    const det = m00 * c00 + m01 * c01 + m02 * c02;
    const scale = Math.max(Math.abs(m00), Math.abs(m11), Math.abs(m22));
    if (scale > 0 && Math.abs(det) > SINGULAR_DETERMINANT * scale * scale * scale) {
      const c11 = m00 * m22 - m02 * m02;
      const c12 = m01 * m02 - m00 * m12;
      const c22 = m00 * m11 - m01 * m01;
      const rx = -q[3];
      const ry = -q[6];
      const rz = -q[8];
      const x = (c00 * rx + c01 * ry + c02 * rz) / det;
      const y = (c01 * rx + c11 * ry + c12 * rz) / det;
      const z = (c02 * rx + c12 * ry + c22 * rz) / det;
      const reach2 = (x - mx) ** 2 + (y - my) ** 2 + (z - mz) ** 2;
      if (reach2 <= MAX_OPTIMUM_REACH * MAX_OPTIMUM_REACH * len2) {
        this.optX = x;
        this.optY = y;
        this.optZ = z;
        return Math.max(0, evaluate(q, x, y, z)) + tieBreak;
      }
    }
    let best = evaluate(q, ax, ay, az);
    this.optX = ax;
    this.optY = ay;
    this.optZ = az;
    const atB = evaluate(q, bx, by, bz);
    if (atB < best) {
      best = atB;
      this.optX = bx;
      this.optY = by;
      this.optZ = bz;
    }
    const atMid = evaluate(q, mx, my, mz);
    if (atMid < best) {
      best = atMid;
      this.optX = mx;
      this.optY = my;
      this.optZ = mz;
    }
    return Math.max(0, best) + tieBreak;
  }

  /**
   * Topology and geometry checks for collapsing edge (a, b) onto point p.
   *
   * The link condition (the two endpoints share exactly the vertices opposite the edge) stops
   * collapses that would glue two sheets together or create non-manifold edges, which is what
   * keeps closed meshes closed. Two boundary vertices joined by an interior edge would pinch the
   * surface into a bow tie, so that is refused too. Finally no surviving face may flip or
   * degenerate.
   */
  private canCollapse(a: number, b: number, px: number, py: number, pz: number): boolean {
    const T = this.tris;
    const listA = this.liveAdj(a);
    const listB = this.liveAdj(b);
    const stamp = ++this.stamp;
    let shared = 0;
    for (const t of listA) {
      const o = t * 3;
      if (T[o] === b || T[o + 1] === b || T[o + 2] === b) {
        shared++;
      }
      for (let k = 0; k < 3; k++) {
        this.mark[T[o + k]] = stamp;
      }
    }
    if (shared === 0 || shared > 2) {
      return false;
    }
    if (this.boundary[a] && this.boundary[b] && shared !== 1) {
      return false;
    }
    let common = 0;
    for (const t of listB) {
      for (let k = 0; k < 3; k++) {
        const x = T[t * 3 + k];
        if (x !== a && x !== b && this.mark[x] === stamp && this.mark2[x] !== stamp) {
          this.mark2[x] = stamp;
          common++;
        }
      }
    }
    if (common !== shared) {
      return false;
    }
    return (
      this.facesStayValid(a, b, listA, px, py, pz) && this.facesStayValid(b, a, listB, px, py, pz)
    );
  }

  /** Faces around `v` that survive the collapse must neither flip nor turn into slivers. */
  private facesStayValid(
    v: number,
    other: number,
    list: number[],
    px: number,
    py: number,
    pz: number,
  ): boolean {
    const T = this.tris;
    const P = this.pos;
    const c = this.corner;
    for (const t of list) {
      const o = t * 3;
      if (T[o] === other || T[o + 1] === other || T[o + 2] === other) {
        continue;
      }
      for (let k = 0; k < 3; k++) {
        const s = T[o + k] * 3;
        c[k * 3] = P[s];
        c[k * 3 + 1] = P[s + 1];
        c[k * 3 + 2] = P[s + 2];
      }
      const before = faceShape(c);
      const nx = shapeNx;
      const ny = shapeNy;
      const nz = shapeNz;
      for (let k = 0; k < 3; k++) {
        if (T[o + k] === v) {
          c[k * 3] = px;
          c[k * 3 + 1] = py;
          c[k * 3 + 2] = pz;
        }
      }
      const after = faceShape(c);
      if (after < MIN_FACE_QUALITY && after < before) {
        return false;
      }
      const lenBefore = Math.hypot(nx, ny, nz);
      const lenAfter = Math.hypot(shapeNx, shapeNy, shapeNz);
      if (lenBefore > 0 && lenAfter > 0) {
        const dot = (nx * shapeNx + ny * shapeNy + nz * shapeNz) / (lenBefore * lenAfter);
        if (dot < MIN_NORMAL_DOT) {
          return false;
        }
      }
    }
    return true;
  }

  /** Merge b into a at point p. Faces shared by both vanish; b's other faces are rewired to a. */
  private collapse(a: number, b: number, px: number, py: number, pz: number): void {
    const T = this.tris;
    const Q = this.quadric;
    this.pos[a * 3] = px;
    this.pos[a * 3 + 1] = py;
    this.pos[a * 3 + 2] = pz;
    for (let k = 0; k < 10; k++) {
      Q[a * 10 + k] += Q[b * 10 + k];
    }
    this.vertDead[b] = 1;
    this.mergedInto[b] = a;
    if (this.boundary[b]) {
      this.boundary[a] = 1;
    }
    this.version[a]++;
    const listA = this.adj[a];
    for (const t of this.liveAdj(b)) {
      const o = t * 3;
      if (T[o] === a || T[o + 1] === a || T[o + 2] === a) {
        this.triDead[t] = 1;
        this.liveTriangles--;
        continue;
      }
      for (let k = 0; k < 3; k++) {
        if (T[o + k] === b) {
          T[o + k] = a;
        }
      }
      listA.push(t);
    }
    this.adj[b] = [];
    for (const w of this.collectNeighbours(a)) {
      this.pushEdge(a, w);
    }
  }

  private distanceToTriangle(t: number, px: number, py: number, pz: number): number {
    const T = this.tris;
    const P = this.pos;
    const a = T[t * 3] * 3;
    const b = T[t * 3 + 1] * 3;
    const c = T[t * 3 + 2] * 3;
    return pointTriangleDistanceSq(
      px,
      py,
      pz,
      P[a],
      P[a + 1],
      P[a + 2],
      P[b],
      P[b + 1],
      P[b + 2],
      P[c],
      P[c + 1],
      P[c + 2],
    );
  }
}

/** Value of quadric q at point (x, y, z): the weighted sum of squared plane distances. */
function evaluate(q: Float64Array, x: number, y: number, z: number): number {
  return (
    q[0] * x * x +
    2 * q[1] * x * y +
    2 * q[2] * x * z +
    2 * q[3] * x +
    q[4] * y * y +
    2 * q[5] * y * z +
    2 * q[6] * y +
    q[7] * z * z +
    2 * q[8] * z +
    q[9]
  );
}

/** Unnormalised normal of the last face passed to `faceShape`. Module scratch avoids allocation. */
let shapeNx = 0;
let shapeNy = 0;
let shapeNz = 0;

/**
 * Shape quality of the triangle in `c` (three xyz corners): twice the area over the summed squared
 * edge lengths, scale independent, 0 for a degenerate face. Also leaves its normal in `shape*`.
 */
function faceShape(c: Float64Array): number {
  const ux = c[3] - c[0];
  const uy = c[4] - c[1];
  const uz = c[5] - c[2];
  const vx = c[6] - c[0];
  const vy = c[7] - c[1];
  const vz = c[8] - c[2];
  shapeNx = uy * vz - uz * vy;
  shapeNy = uz * vx - ux * vz;
  shapeNz = ux * vy - uy * vx;
  const wx = c[6] - c[3];
  const wy = c[7] - c[4];
  const wz = c[8] - c[5];
  const edges =
    ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz + wx * wx + wy * wy + wz * wz;
  if (edges === 0) {
    return 0;
  }
  return Math.hypot(shapeNx, shapeNy, shapeNz) / edges;
}

/**
 * Squared distance from point p to triangle abc, by locating p's closest feature (vertex, edge or
 * face interior) from barycentric sign tests (Ericson, Real-Time Collision Detection, 5.1.5).
 */
function pointTriangleDistanceSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return apx * apx + apy * apy + apz * apz;
  }
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return bpx * bpx + bpy * bpy + bpz * bpz;
  }
  let qx: number;
  let qy: number;
  let qz: number;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    qx = ax + v * abx;
    qy = ay + v * aby;
    qz = az + v * abz;
    return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  }
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return cpx * cpx + cpy * cpy + cpz * cpz;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    qx = ax + w * acx;
    qy = ay + w * acy;
    qz = az + w * acz;
    return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    qx = bx + w * (cx - bx);
    qy = by + w * (cy - by);
    qz = bz + w * (cz - bz);
    return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  qx = ax + abx * v + acx * w;
  qy = ay + aby * v + acy * w;
  qz = az + abz * v + acz * w;
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}
