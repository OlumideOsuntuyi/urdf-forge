/**
 * Approximate convex decomposition for collision shapes.
 *
 * Physics engines collide convex hulls cheaply, but the hull of a concave part (a bracket, a
 * gripper finger, a U-channel) fills in the very gaps other bodies need to pass through. This
 * splits the mesh into a handful of pieces whose hulls hug it more closely. It is a greedy,
 * top-down scheme in the spirit of V-HACD, kept deliberately simple: the most concave piece is cut
 * by an axis-aligned plane, chosen as the cut that shrinks the total hull volume most, until every
 * piece is nearly convex or the hull budget is spent.
 */
import { convexHull } from "./hull";

export interface DecomposeOptions {
  /** Upper bound on hulls (default 8). */
  maxHulls?: number;
  /** Stop splitting a part when its concavity is below this fraction of the mesh bounding-box diagonal (default 0.02). */
  concavity?: number;
  /** Simplify each hull to at most this many vertices (default 64). */
  maxVerticesPerHull?: number;
}

/**
 * Directions probed when collecting hull candidates. Every point that is extreme along some
 * direction is a hull vertex, so this filters a large part down to a few hundred genuine hull
 * points before the (much slower) incremental hull runs.
 */
const HULL_DIRECTIONS = 256;
/** Coarser probe used for scoring candidate cuts, where only relative volumes matter. */
const SCORE_DIRECTIONS = 64;
/** Surface samples (triangle corners and centroids) used to measure concavity. */
const MAX_CONCAVITY_SAMPLES = 1500;
/** Triangles of a part sampled when scoring its candidate cuts. */
const MAX_SCORE_TRIANGLES = 4000;
/** Candidate cut positions along each axis, as fractions of the part's extent. */
const SPLIT_FRACTIONS = [0.25, 0.5, 0.75];
/**
 * Half-thickness given to flat or linear pieces, as a fraction of the mesh diagonal, so they
 * still produce a closed hull instead of failing.
 */
const FLAT_THICKNESS = 5e-4;
/**
 * A cut has to shrink the summed hull volume by at least this fraction to be worth a hull.
 * Without it, "concavity" that comes from internal faces (overlapping solids exported as one
 * soup, where a face sits inside the material) would keep splitting a piece that no cut can
 * improve, spending the whole hull budget on slivers. A cut justified only by a follow-up cut
 * spends two hulls, so it has to earn twice this.
 */
const MIN_VOLUME_GAIN = 0.05;

/** How to give flat pieces a thickness without growing the mesh's bounding box. */
interface Padding {
  thickness: number;
  min: number[];
  max: number[];
}

interface Cut {
  left: Int32Array;
  right: Int32Array;
  /** The parent's scoring sample, split the same way as the triangles. */
  leftSample: Int32Array;
  rightSample: Int32Array;
  leftVolume: number;
  rightVolume: number;
}

interface Part {
  /** Indices of the source triangles in this piece. */
  tris: Int32Array;
  concavity: number;
  /** No cut managed to separate this piece; leave it as one hull. */
  settled: boolean;
}

/**
 * Split a triangle soup into at most `maxHulls` convex hulls that together approximate it.
 * Convex input (a box, a sphere) comes back as exactly one hull. Every hull is a closed,
 * outward-wound convex soup with at most `maxVerticesPerHull` vertices.
 */
export function convexDecomposition(
  positions: Float32Array,
  opts: DecomposeOptions = {},
): Float32Array[] {
  const maxHulls = Math.max(1, Math.floor(opts.maxHulls ?? 8));
  const maxVertices = Math.max(4, Math.floor(opts.maxVerticesPerHull ?? 64));
  const triangleCount = Math.floor(positions.length / 9);
  if (triangleCount === 0) {
    return [];
  }
  const diagonal = diagonalOf(positions, triangleCount * 3);
  const threshold = (opts.concavity ?? 0.02) * diagonal;
  const pad = paddingFor(positions, triangleCount * 3, diagonal);

  const centroids = new Float64Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t++) {
    const o = t * 9;
    for (let k = 0; k < 3; k++) {
      centroids[t * 3 + k] = (positions[o + k] + positions[o + 3 + k] + positions[o + 6 + k]) / 3;
    }
  }

  const makePart = (tris: Int32Array): Part => ({
    tris,
    // With a budget of one hull there is nothing to decide, so skip the measurement.
    concavity: maxHulls > 1 ? partConcavity(positions, tris, diagonal, pad) : 0,
    settled: false,
  });

  const all = new Int32Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) {
    all[t] = t;
  }
  const parts: Part[] = [makePart(all)];
  while (parts.length < maxHulls) {
    let worst = -1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.settled || p.concavity <= threshold) {
        continue;
      }
      if (worst < 0 || p.concavity > parts[worst].concavity) {
        worst = i;
      }
    }
    if (worst < 0) {
      break;
    }
    const cut = chooseCut(positions, parts[worst].tris, centroids, pad);
    if (!cut) {
      parts[worst].settled = true;
      continue;
    }
    parts.splice(worst, 1, makePart(cut.left), makePart(cut.right));
  }

  return parts.map((p) => {
    const candidates = extremePoints(cornersOf(positions, p.tris), directions(HULL_DIRECTIONS));
    return closedHull(reduceTo(candidates, maxVertices), pad, maxVertices);
  });
}

/**
 * Largest depth of the part's surface inside its convex hull (0 for convex input).
 *
 * Depth is measured along the surface normal, in both directions, to the hull boundary, and the
 * shorter of the two is kept. Measuring along the normal (rather than the straight distance to
 * the nearest hull face) is what sees the inside of a U-channel or a slot in a thin plate: there
 * the nearest hull face is the side of the plate, a hair away, while the gap the hull fills is
 * deep. Taking the shorter direction makes the result independent of the mesh's winding. Samples
 * are triangle corners and centroids, subsampled to about 1500 for speed; samples outside the
 * hull (possible when the hull was simplified) count as zero.
 */
export function concavityOf(positions: Float32Array, hull: Float32Array): number {
  const triangleCount = Math.floor(positions.length / 9);
  const hullDiagonal = diagonalOf(hull, Math.floor(hull.length / 3));
  return concavityOfTriangles(positions, null, triangleCount, planesOf(hull), hullDiagonal * 1e-6);
}

function partConcavity(
  positions: Float32Array,
  tris: Int32Array,
  diagonal: number,
  pad: Padding,
): number {
  const candidates = extremePoints(cornersOf(positions, tris), directions(HULL_DIRECTIONS));
  const hull = closedHull(candidates, pad, Infinity);
  return concavityOfTriangles(positions, tris, tris.length, planesOf(hull), diagonal * 1e-6);
}

function concavityOfTriangles(
  positions: Float32Array,
  tris: Int32Array | null,
  count: number,
  planes: Float64Array,
  tolerance: number,
): number {
  const stride = Math.max(1, Math.ceil((count * 4) / MAX_CONCAVITY_SAMPLES));
  let worst = 0;
  for (let i = 0; i < count; i += stride) {
    const o = (tris ? tris[i] : i) * 9;
    const ax = positions[o];
    const ay = positions[o + 1];
    const az = positions[o + 2];
    const ux = positions[o + 3] - ax;
    const uy = positions[o + 4] - ay;
    const uz = positions[o + 5] - az;
    const vx = positions[o + 6] - ax;
    const vy = positions[o + 7] - ay;
    const vz = positions[o + 8] - az;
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
    for (let s = 0; s < 4; s++) {
      let px: number;
      let py: number;
      let pz: number;
      if (s < 3) {
        px = positions[o + s * 3];
        py = positions[o + s * 3 + 1];
        pz = positions[o + s * 3 + 2];
      } else {
        px = ax + (ux + vx) / 3;
        py = ay + (uy + vy) / 3;
        pz = az + (uz + vz) / 3;
      }
      const depth = rayDepth(planes, px, py, pz, nx, ny, nz, tolerance);
      if (depth > worst) {
        worst = depth;
      }
    }
  }
  return worst;
}

/**
 * Distance from p to the hull boundary along +n and -n, whichever is shorter. For a point inside
 * a convex polytope the exit along a ray is the nearest of the face planes it heads towards.
 */
function rayDepth(
  planes: Float64Array,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  tolerance: number,
): number {
  let forward = Infinity;
  let backward = Infinity;
  for (let f = 0; f < planes.length; f += 4) {
    const s = planes[f] * px + planes[f + 1] * py + planes[f + 2] * pz + planes[f + 3];
    if (s > tolerance) {
      return 0;
    }
    const dn = planes[f] * nx + planes[f + 1] * ny + planes[f + 2] * nz;
    if (dn > 1e-12) {
      const t = -s / dn;
      if (t < forward) {
        forward = t;
      }
    } else if (dn < -1e-12) {
      const t = s / dn;
      if (t < backward) {
        backward = t;
      }
    }
  }
  const depth = Math.min(forward, backward);
  if (!Number.isFinite(depth)) {
    return 0;
  }
  return Math.max(0, depth);
}

/**
 * Pick the cut for a concave part: the one with the smallest summed child hull volume, i.e. the
 * cut that removes the most empty space from the collision shape. It must beat the part's own
 * hull by MIN_VOLUME_GAIN. Some shapes need two cuts before any volume comes off (a square frame
 * cut once leaves two U-shapes whose hulls still fill the hole), so when no single cut helps,
 * each candidate is also scored by its children's best follow-up cuts. Returns null when nothing
 * helps, and the part is kept whole.
 *
 * Volumes are measured on one fixed sample of the part's triangles, and every child is scored on
 * its share of that same sample. Comparing hulls of the same points keeps the comparison fair: an
 * independent sample per child would miss different extremes each time, and that noise alone can
 * look like a few percent of "gain".
 */
function chooseCut(
  positions: Float32Array,
  tris: Int32Array,
  centroids: Float64Array,
  pad: Padding,
): Cut | null {
  const sample = sampleOf(tris);
  const cuts = candidateCuts(positions, tris, sample, centroids, pad);
  if (!cuts.length) {
    return null;
  }
  const whole = hullVolume(positions, sample, pad);
  let best = cuts[0];
  for (const c of cuts) {
    if (c.leftVolume + c.rightVolume < best.leftVolume + best.rightVolume) {
      best = c;
    }
  }
  if (best.leftVolume + best.rightVolume <= whole * (1 - MIN_VOLUME_GAIN)) {
    return best;
  }
  let deep: Cut | null = null;
  let deepScore = Infinity;
  for (const c of cuts) {
    const score =
      bestFollowUp(positions, c.left, c.leftSample, c.leftVolume, centroids, pad) +
      bestFollowUp(positions, c.right, c.rightSample, c.rightVolume, centroids, pad);
    if (score < deepScore) {
      deepScore = score;
      deep = c;
    }
  }
  return deepScore <= whole * (1 - 2 * MIN_VOLUME_GAIN) ? deep : null;
}

/** Smallest summed hull volume reachable from this piece with at most one more cut. */
function bestFollowUp(
  positions: Float32Array,
  tris: Int32Array,
  sample: Int32Array,
  volume: number,
  centroids: Float64Array,
  pad: Padding,
): number {
  let best = volume;
  for (const c of candidateCuts(positions, tris, sample, centroids, pad)) {
    best = Math.min(best, c.leftVolume + c.rightVolume);
  }
  return best;
}

/**
 * The nine axis-aligned cuts (3 axes x 25/50/75% of the extent) that leave both sides non-empty,
 * with their child hull volumes. Whole triangles are assigned by centroid, so no geometry is
 * clipped and every source triangle ends up in exactly one piece. `sample` (a subset of `tris`)
 * is split by the same rule and used for the volumes.
 */
function candidateCuts(
  positions: Float32Array,
  tris: Int32Array,
  sample: Int32Array,
  centroids: Float64Array,
  pad: Padding,
): Cut[] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) {
    for (let c = 0; c < 9; c++) {
      const v = positions[t * 9 + c];
      const k = c % 3;
      if (v < min[k]) {
        min[k] = v;
      }
      if (v > max[k]) {
        max[k] = v;
      }
    }
  }
  const cuts: Cut[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const extent = max[axis] - min[axis];
    if (!(extent > 0)) {
      continue;
    }
    for (const fraction of SPLIT_FRACTIONS) {
      const cut = min[axis] + fraction * extent;
      const [left, right] = splitBy(tris, centroids, axis, cut);
      if (left.length === 0 || right.length === 0) {
        continue;
      }
      const [leftSample, rightSample] = splitBy(sample, centroids, axis, cut);
      cuts.push({
        left,
        right,
        leftSample,
        rightSample,
        leftVolume: hullVolume(positions, leftSample, pad),
        rightVolume: hullVolume(positions, rightSample, pad),
      });
    }
  }
  return cuts;
}

/** Triangles whose centroid lies below `cut` along `axis`, and the rest. */
function splitBy(
  tris: Int32Array,
  centroids: Float64Array,
  axis: number,
  cut: number,
): [Int32Array, Int32Array] {
  const left = new Int32Array(tris.length);
  const right = new Int32Array(tris.length);
  let nl = 0;
  let nr = 0;
  for (const t of tris) {
    if (centroids[t * 3 + axis] < cut) {
      left[nl++] = t;
    } else {
      right[nr++] = t;
    }
  }
  return [left.slice(0, nl), right.slice(0, nr)];
}

/**
 * At most about MAX_SCORE_TRIANGLES of the triangles, picked by a multiplicative hash of the
 * triangle index rather than a fixed stride: a stride lines up with the row-by-row order of
 * tessellated faces and can skip a whole edge row, while the hash scatters evenly.
 */
function sampleOf(tris: Int32Array): Int32Array {
  if (tris.length <= MAX_SCORE_TRIANGLES) {
    return tris;
  }
  const limit = (MAX_SCORE_TRIANGLES / tris.length) * 4294967296;
  const out = new Int32Array(tris.length);
  let n = 0;
  for (const t of tris) {
    if (Math.imul(t + 1, 2654435761) >>> 0 < limit) {
      out[n++] = t;
    }
  }
  return n > 0 ? out.slice(0, n) : tris.slice(0, MAX_SCORE_TRIANGLES);
}

/** Hull volume of the listed triangles' corners, probed along a coarse set of directions. */
function hullVolume(positions: Float32Array, tris: Int32Array, pad: Padding): number {
  if (tris.length === 0) {
    return 0;
  }
  const candidates = extremePoints(cornersOf(positions, tris), directions(SCORE_DIRECTIONS));
  return volumeOf(closedHull(candidates, pad, Infinity));
}

/** The three corners of each listed triangle, as a flat xyz array. */
function cornersOf(positions: Float32Array, tris: Int32Array): Float64Array {
  const out = new Float64Array(tris.length * 9);
  for (let i = 0; i < tris.length; i++) {
    const o = tris[i] * 9;
    for (let k = 0; k < 9; k++) {
      out[i * 9 + k] = positions[o + k];
    }
  }
  return out;
}

const directionCache = new Map<number, Float64Array>();

/**
 * `count` well-spread unit directions: the six axes first, so the hull always keeps the part's
 * bounding box, then a Fibonacci spiral over the sphere for even coverage.
 */
function directions(count: number): Float64Array {
  const cached = directionCache.get(count);
  if (cached) {
    return cached;
  }
  const out = new Float64Array(count * 3);
  const axes = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
  const fixed = Math.min(6, count);
  out.set(axes.slice(0, fixed * 3));
  const spiral = count - fixed;
  for (let i = 0; i < spiral; i++) {
    const z = 1 - (2 * (i + 0.5)) / spiral;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const theta = i * 2.399963229728653;
    out[(fixed + i) * 3] = r * Math.cos(theta);
    out[(fixed + i) * 3 + 1] = r * Math.sin(theta);
    out[(fixed + i) * 3 + 2] = z;
  }
  directionCache.set(count, out);
  return out;
}

/** The distinct points that are furthest along at least one of `dirs`, as a flat xyz array. */
function extremePoints(points: Float64Array, dirs: Float64Array): Float64Array {
  const pointCount = points.length / 3;
  const dirCount = dirs.length / 3;
  const bestIndex = new Int32Array(dirCount).fill(-1);
  const bestValue = new Float64Array(dirCount).fill(-Infinity);
  for (let i = 0; i < pointCount; i++) {
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const z = points[i * 3 + 2];
    for (let j = 0; j < dirCount; j++) {
      const v = x * dirs[j * 3] + y * dirs[j * 3 + 1] + z * dirs[j * 3 + 2];
      if (v > bestValue[j]) {
        bestValue[j] = v;
        bestIndex[j] = i;
      }
    }
  }
  const seen = new Set<number>();
  const out: number[] = [];
  for (const i of bestIndex) {
    if (i < 0 || seen.has(i)) {
      continue;
    }
    seen.add(i);
    out.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
  }
  return new Float64Array(out);
}

/**
 * Cut a set of hull candidates down to at most `maxPoints` by keeping the extremes along fewer,
 * still well-spread directions. Probing m directions can never return more than m points, so the
 * loop ends; it starts generous and tightens so the budget is used rather than undershot.
 */
function reduceTo(points: Float64Array, maxPoints: number): Float64Array {
  if (points.length / 3 <= maxPoints) {
    return points;
  }
  let count = Math.min(HULL_DIRECTIONS, maxPoints * 4);
  while (count > maxPoints) {
    const kept = extremePoints(points, directions(count));
    if (kept.length / 3 <= maxPoints) {
      return kept;
    }
    count = Math.floor(count * 0.75);
  }
  return extremePoints(points, directions(maxPoints));
}

/**
 * Convex hull that always succeeds. Flat or collinear pieces (a single face, a thin fin) have no
 * 3D hull, so they are given a small thickness by offsetting copies of the points along each axis,
 * which turns them into a thin closed slab that physics engines accept. The offsets are clamped
 * to the mesh's bounding box, so a face lying on the outside of the part thickens inwards and
 * the collision shape never grows past the visual one.
 */
function closedHull(points: Float64Array, pad: Padding, maxPoints: number): Float32Array {
  try {
    return convexHull(Float32Array.from(points), Infinity);
  } catch {
    // Degenerate point set: thicken below.
  }
  const count = points.length / 3;
  const thick = new Float64Array(count * 21);
  const offsets = [0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 7; k++) {
      const o = (i * 7 + k) * 3;
      for (let axis = 0; axis < 3; axis++) {
        const v = points[i * 3 + axis] + offsets[k * 3 + axis] * pad.thickness;
        thick[o + axis] = Math.min(pad.max[axis], Math.max(pad.min[axis], v));
      }
    }
  }
  const candidates = reduceTo(extremePoints(thick, directions(HULL_DIRECTIONS)), maxPoints);
  return convexHull(Float32Array.from(candidates), Infinity);
}

/**
 * Thickness for flat pieces and the box it is clamped to. Axes along which the whole mesh is
 * flat (a plate modelled as a single sheet) are left unclamped, or the slab would collapse again.
 */
function paddingFor(positions: Float32Array, pointCount: number, diagonal: number): Padding {
  const thickness = Math.max(diagonal * FLAT_THICKNESS, 1e-6);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pointCount; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const v = positions[i * 3 + axis];
      if (v < min[axis]) {
        min[axis] = v;
      }
      if (v > max[axis]) {
        max[axis] = v;
      }
    }
  }
  for (let axis = 0; axis < 3; axis++) {
    if (max[axis] - min[axis] <= thickness * 2) {
      min[axis] = -Infinity;
      max[axis] = Infinity;
    }
  }
  return { thickness, min, max };
}

/** Outward unit normal and offset (n, d with n.p + d = 0) of every non-degenerate hull face. */
function planesOf(hull: Float32Array): Float64Array {
  const faces = Math.floor(hull.length / 9);
  const out = new Float64Array(faces * 4);
  let n = 0;
  for (let t = 0; t < faces; t++) {
    const o = t * 9;
    const ux = hull[o + 3] - hull[o];
    const uy = hull[o + 4] - hull[o + 1];
    const uz = hull[o + 5] - hull[o + 2];
    const vx = hull[o + 6] - hull[o];
    const vy = hull[o + 7] - hull[o + 1];
    const vz = hull[o + 8] - hull[o + 2];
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
    out[n * 4] = nx;
    out[n * 4 + 1] = ny;
    out[n * 4 + 2] = nz;
    out[n * 4 + 3] = -(nx * hull[o] + ny * hull[o + 1] + nz * hull[o + 2]);
    n++;
  }
  return out.slice(0, n * 4);
}

/** Enclosed volume of a closed soup by the divergence theorem. */
function volumeOf(soup: Float32Array): number {
  let v = 0;
  for (let o = 0; o + 8 < soup.length; o += 9) {
    const ax = soup[o];
    const ay = soup[o + 1];
    const az = soup[o + 2];
    const bx = soup[o + 3];
    const by = soup[o + 4];
    const bz = soup[o + 5];
    const cx = soup[o + 6];
    const cy = soup[o + 7];
    const cz = soup[o + 8];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(v / 6);
}

function diagonalOf(positions: Float32Array, pointCount: number): number {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pointCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  if (pointCount === 0) {
    return 0;
  }
  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
}
