import { describe, expect, it } from "vitest";
import { simplifyMesh } from "../src/core/mesh/simplify";
import { concavityOf, convexDecomposition } from "../src/core/mesh/decompose";
import { bounds, isWatertight, massProperties } from "../src/core/mesh/massprops";
import { boxPositions } from "../src/core/mesh/ops";
import { convexHull } from "../src/core/mesh/hull";

type V3 = [number, number, number];

/**
 * Subdivided quad patch from `origin` spanning edge vectors `u` and `v`, wound so that u x v is
 * the front side.
 */
function patch(out: number[], origin: V3, u: V3, v: V3, nu: number, nv: number): void {
  const at = (i: number, j: number): V3 => {
    const s = i / nu;
    const t = j / nv;
    return [0, 1, 2].map((k) => origin[k] + u[k] * s + v[k] * t) as V3;
  };
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const p00 = at(i, j);
      const p10 = at(i + 1, j);
      const p11 = at(i + 1, j + 1);
      const p01 = at(i, j + 1);
      out.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
    }
  }
}

/** Outward-wound box surface with every face split into `n` x `n` quads. */
function gridBox(min: V3, max: V3, n: number): number[] {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const out: number[] = [];
  patch(out, [x0, y0, z0], [0, 0, dz], [0, dy, 0], n, n);
  patch(out, [x1, y0, z0], [0, dy, 0], [0, 0, dz], n, n);
  patch(out, [x0, y0, z0], [dx, 0, 0], [0, 0, dz], n, n);
  patch(out, [x0, y1, z0], [0, 0, dz], [dx, 0, 0], n, n);
  patch(out, [x0, y0, z0], [0, dy, 0], [dx, 0, 0], n, n);
  patch(out, [x0, y0, z1], [dx, 0, 0], [0, dy, 0], n, n);
  return out;
}

/** Sphere made by projecting a subdivided cube: 12 n^2 triangles, closed and outward wound. */
function cubeSphere(n: number, radius = 1): Float32Array {
  const raw = gridBox([-1, -1, -1], [1, 1, 1], n);
  for (let i = 0; i < raw.length; i += 3) {
    const l = Math.hypot(raw[i], raw[i + 1], raw[i + 2]);
    raw[i] = (raw[i] / l) * radius;
    raw[i + 1] = (raw[i + 1] / l) * radius;
    raw[i + 2] = (raw[i + 2] / l) * radius;
  }
  return new Float32Array(raw);
}

/** Flat unit square at z = 0 split into n x n quads, facing +z. */
function gridPlane(n: number): Float32Array {
  const out: number[] = [];
  patch(out, [0, 0, 0], [1, 0, 0], [0, 1, 0], n, n);
  return new Float32Array(out);
}

/** Signed volume: positive only when the soup is wound outward. */
function signedVolume(p: Float32Array): number {
  let v = 0;
  for (let o = 0; o + 8 < p.length; o += 9) {
    v +=
      p[o] * (p[o + 4] * p[o + 8] - p[o + 5] * p[o + 7]) -
      p[o + 1] * (p[o + 3] * p[o + 8] - p[o + 5] * p[o + 6]) +
      p[o + 2] * (p[o + 3] * p[o + 7] - p[o + 4] * p[o + 6]);
  }
  return v / 6;
}

/** Every face normal z component, for checking a flat mesh did not fold. */
function faceNormalsZ(p: Float32Array): { minZ: number; area: number } {
  let minZ = Infinity;
  let area = 0;
  for (let o = 0; o + 8 < p.length; o += 9) {
    const ux = p[o + 3] - p[o];
    const uy = p[o + 4] - p[o + 1];
    const vx = p[o + 6] - p[o];
    const vy = p[o + 7] - p[o + 1];
    const z = ux * vy - uy * vx;
    minZ = Math.min(minZ, z);
    area += z / 2;
  }
  return { minZ, area };
}

/** A hull is convex when every one of its vertices lies on or behind every face plane. */
function isConvex(hull: Float32Array, tol = 1e-5): boolean {
  for (let o = 0; o + 8 < hull.length; o += 9) {
    const ux = hull[o + 3] - hull[o];
    const uy = hull[o + 4] - hull[o + 1];
    const uz = hull[o + 5] - hull[o + 2];
    const vx = hull[o + 6] - hull[o];
    const vy = hull[o + 7] - hull[o + 1];
    const vz = hull[o + 8] - hull[o + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l === 0) {
      continue;
    }
    for (let i = 0; i < hull.length; i += 3) {
      const d =
        (nx * (hull[i] - hull[o]) +
          ny * (hull[i + 1] - hull[o + 1]) +
          nz * (hull[i + 2] - hull[o + 2])) /
        l;
      if (d > tol) {
        return false;
      }
    }
  }
  return true;
}

function uniqueVertexCount(p: Float32Array): number {
  const seen = new Set<string>();
  for (let i = 0; i < p.length; i += 3) {
    seen.add(`${p[i]},${p[i + 1]},${p[i + 2]}`);
  }
  return seen.size;
}

/** U-channel made of three overlapping subdivided boxes: a base bar and two uprights. */
function uShape(): Float32Array {
  return new Float32Array([
    ...gridBox([0, 0, 0], [3, 1, 1], 6),
    ...gridBox([0, 0, 1], [1, 1, 3], 6),
    ...gridBox([2, 0, 1], [3, 1, 3], 6),
  ]);
}

describe("simplifyMesh", () => {
  it("reaches the target on a sphere and stays closed and outward", () => {
    const sphere = cubeSphere(24);
    const before = massProperties(sphere)!;
    expect(before.watertight).toBe(true);
    const target = Math.round((sphere.length / 9) * 0.25);
    const res = simplifyMesh(sphere, { ratio: 0.25 });
    expect(res.sourceTriangles).toBe(sphere.length / 9);
    expect(res.triangles).toBe(res.positions.length / 9);
    expect(res.triangles).toBeLessThanOrEqual(target);
    expect(res.triangles).toBeGreaterThan(target * 0.95);
    const after = massProperties(res.positions)!;
    expect(after.watertight).toBe(true);
    expect(Math.abs(after.volume - before.volume) / before.volume).toBeLessThan(0.03);
    expect(signedVolume(res.positions)).toBeGreaterThan(0);
    expect(res.maxError).toBeGreaterThan(0);
    expect(res.maxError).toBeLessThan(0.05);
  });

  it("lets targetTriangles win over ratio", () => {
    const sphere = cubeSphere(12);
    const res = simplifyMesh(sphere, { targetTriangles: 300, ratio: 0.9 });
    expect(res.triangles).toBeLessThanOrEqual(300);
    expect(res.triangles).toBeGreaterThan(280);
    expect(isWatertight(res.positions)).toBe(true);
  });

  it("keeps normals pointing out on a heavy reduction", () => {
    const sphere = cubeSphere(16);
    const res = simplifyMesh(sphere, { ratio: 0.05 });
    expect(isWatertight(res.positions)).toBe(true);
    const v = signedVolume(res.positions);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeGreaterThan(signedVolume(sphere) * 0.85);
  });

  it("collapses a flat plane while keeping its outline", () => {
    const plane = gridPlane(30);
    const res = simplifyMesh(plane, { targetTriangles: 100 });
    expect(res.triangles).toBeLessThanOrEqual(100);
    const b0 = bounds(plane);
    const b1 = bounds(res.positions);
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(b1.min[k] - b0.min[k])).toBeLessThan(1e-6);
      expect(Math.abs(b1.max[k] - b0.max[k])).toBeLessThan(1e-6);
    }
    const { minZ, area } = faceNormalsZ(res.positions);
    expect(minZ).toBeGreaterThan(0);
    expect(Math.abs(area - 1)).toBeLessThan(1e-4);
    expect(res.maxError).toBeLessThan(1e-6);
  });

  it("still runs with boundary preservation off", () => {
    const plane = gridPlane(20);
    const res = simplifyMesh(plane, { ratio: 0.1, preserveBoundary: false });
    expect(res.triangles).toBeLessThanOrEqual(80);
    expect(faceNormalsZ(res.positions).minZ).toBeGreaterThan(0);
  });

  it("returns a copy of tiny or already small meshes", () => {
    const box = boxPositions(1, 2, 3);
    const tiny = simplifyMesh(box.subarray(0, 6 * 9));
    expect(tiny.triangles).toBe(6);
    expect(Array.from(tiny.positions)).toEqual(Array.from(box.subarray(0, 6 * 9)));
    const same = simplifyMesh(box, { targetTriangles: 50 });
    expect(same.positions).not.toBe(box);
    expect(Array.from(same.positions)).toEqual(Array.from(box));
    expect(same.maxError).toBe(0);
  });

  it("welds float noise on shared corners", () => {
    const sphere = cubeSphere(10);
    for (let i = 0; i < sphere.length; i++) {
      sphere[i] += (((i * 7919) % 13) - 6) * 1e-9;
    }
    const res = simplifyMesh(sphere, { ratio: 0.5 });
    expect(isWatertight(res.positions)).toBe(true);
  });
});

describe("convexDecomposition", () => {
  it("returns one hull for a box", () => {
    const hulls = convexDecomposition(boxPositions(1, 2, 3));
    expect(hulls).toHaveLength(1);
    expect(isWatertight(hulls[0])).toBe(true);
    expect(massProperties(hulls[0])!.volume).toBeCloseTo(6, 5);
  });

  it("returns one hull for a sphere, within the vertex budget", () => {
    const hulls = convexDecomposition(cubeSphere(16), { maxVerticesPerHull: 32 });
    expect(hulls).toHaveLength(1);
    expect(isWatertight(hulls[0])).toBe(true);
    expect(isConvex(hulls[0])).toBe(true);
    expect(uniqueVertexCount(hulls[0])).toBeLessThanOrEqual(32);
    expect(signedVolume(hulls[0])).toBeGreaterThan(0);
  });

  it("splits a U-channel into several closed convex hulls covering it", () => {
    const u = uShape();
    const hulls = convexDecomposition(u);
    expect(hulls.length).toBeGreaterThanOrEqual(2);
    expect(hulls.length).toBeLessThanOrEqual(8);
    const b = bounds(u);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let total = 0;
    for (const h of hulls) {
      expect(isWatertight(h)).toBe(true);
      expect(isConvex(h)).toBe(true);
      expect(signedVolume(h)).toBeGreaterThan(0);
      expect(uniqueVertexCount(h)).toBeLessThanOrEqual(64);
      total += signedVolume(h);
      const hb = bounds(h);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], hb.min[k]);
        max[k] = Math.max(max[k], hb.max[k]);
      }
    }
    for (let k = 0; k < 3; k++) {
      expect(min[k]).toBeCloseTo(b.min[k], 6);
      expect(max[k]).toBeCloseTo(b.max[k], 6);
    }
    // The single hull of the U is the 3 x 1 x 3 block (volume 9); the solid is 7.
    expect(total).toBeLessThan(9);
    expect(total).toBeGreaterThanOrEqual(7 - 1e-6);
  });

  it("measures concavity", () => {
    const box = boxPositions(1, 2, 3);
    expect(concavityOf(box, convexHull(box))).toBeLessThan(1e-6);
    const u = uShape();
    expect(concavityOf(u, convexHull(u))).toBeGreaterThan(0.5);
  });

  it("respects maxHulls", () => {
    const u = uShape();
    expect(convexDecomposition(u, { maxHulls: 2 }).length).toBeLessThanOrEqual(2);
    expect(convexDecomposition(u, { maxHulls: 1 })).toHaveLength(1);
  });

  it("returns nothing for an empty mesh", () => {
    expect(convexDecomposition(new Float32Array(0))).toEqual([]);
  });
});
