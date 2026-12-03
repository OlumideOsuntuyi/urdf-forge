/** Runs collision-mesh jobs in a worker so large meshes do not freeze the window. */
import type { SimplifyOptions } from "@/core/mesh/simplify";
import type { DecomposeOptions } from "@/core/mesh/decompose";

export type MeshJob =
  | { op: "simplify"; positions: Float32Array; simplify: SimplifyOptions }
  | { op: "decompose"; positions: Float32Array; decompose: DecomposeOptions }
  | { op: "hull"; positions: Float32Array };

export interface MeshJobResult {
  parts: Float32Array[];
  /** Simplification only: largest distance from the original surface, metres. */
  maxError: number;
  ms: number;
}

let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<
  number,
  { resolve: (r: MeshJobResult) => void; reject: (e: Error) => void }
>();

function meshWorker(): Worker {
  if (worker) {
    return worker;
  }
  worker = new Worker(new URL("../workers/mesh.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<{ id: number; error?: string } & MeshJobResult>) => {
    const p = pending.get(e.data.id);
    if (!p) {
      return;
    }
    pending.delete(e.data.id);
    if (e.data.error) {
      p.reject(new Error(e.data.error));
    } else {
      p.resolve(e.data);
    }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) {
      p.reject(new Error(e.message || "The mesh worker failed"));
    }
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Run a job. The input is copied, so the caller's array stays usable. */
export function runMeshJob(job: MeshJob): Promise<MeshJobResult> {
  const id = ++nextId;
  const positions = job.positions.slice();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    meshWorker().postMessage({ ...job, positions, id }, [positions.buffer]);
  });
}
