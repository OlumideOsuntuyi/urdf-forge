/// <reference lib="webworker" />
/**
 * Collision-mesh jobs off the UI thread: simplification, convex decomposition and hulls.
 * Request: { id, op, positions, opts }. Reply: { id, parts, maxError } or { id, error }.
 */
import { simplifyMesh } from "../core/mesh/simplify";
import { convexDecomposition } from "../core/mesh/decompose";
import { convexHull } from "../core/mesh/hull";
import type { MeshJob, MeshJobResult } from "../app/meshJobs";

self.onmessage = (e: MessageEvent<{ id: number } & MeshJob>) => {
  const { id, op, positions } = e.data;
  const started = performance.now();
  try {
    let parts: Float32Array[];
    let maxError = 0;
    if (op === "simplify") {
      const r = simplifyMesh(positions, e.data.simplify);
      parts = [r.positions];
      maxError = r.maxError;
    } else if (op === "decompose") {
      parts = convexDecomposition(positions, e.data.decompose);
    } else {
      parts = [convexHull(positions)];
    }
    const reply: { id: number } & MeshJobResult = {
      id,
      parts,
      maxError,
      ms: performance.now() - started,
    };
    (self as unknown as Worker).postMessage(
      reply,
      parts.map((p) => p.buffer as ArrayBuffer),
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
