import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Shield } from "lucide-react";
import { app, useApp } from "@/store/app";
import { linkById, uid, type Collision, type Link, type RobotModel } from "@/core/model";
import { createMeshAsset, linkVisualSoup } from "@/app/actions";
import { runMeshJob, type MeshJobResult } from "@/app/meshJobs";
import { massProperties } from "@/core/mesh/massprops";
import { drawSoups } from "../partPreview";
import { CheckRow, Field, NumberField, Segmented } from "../controls";
import { Dialog } from "./Dialog";

type Method = "simplify" | "decompose" | "hull";

const PALETTE: [number, number, number, number][] = [
  [0.95, 0.55, 0.25, 1],
  [0.35, 0.65, 0.95, 1],
  [0.45, 0.8, 0.45, 1],
  [0.9, 0.4, 0.6, 1],
  [0.75, 0.6, 0.95, 1],
  [0.95, 0.8, 0.3, 1],
  [0.4, 0.85, 0.85, 1],
  [0.85, 0.5, 0.4, 1],
];

const tris = (p: Float32Array) => Math.floor(p.length / 9);

function meshLinks(m: RobotModel): Link[] {
  return m.links.filter((l) => l.visuals.some((v) => v.geometry.type === "mesh"));
}

/**
 * Make collision geometry from a link's visual meshes: a simplified mesh (quadric edge
 * collapse), a set of convex pieces (approximate convex decomposition), or one convex hull.
 */
export function CollisionDialog({ linkId }: { linkId: string }) {
  const model = useApp((s) => s.model);
  const L = linkById(model, linkId);
  const source = useMemo(() => (L ? linkVisualSoup(L) : new Float32Array()), [L]);
  const [method, setMethod] = useState<Method>("simplify");
  const [percent, setPercent] = useState(10);
  const [maxHulls, setMaxHulls] = useState(8);
  const [concavity, setConcavity] = useState(2);
  const [maxVerts, setMaxVerts] = useState(64);
  const [allLinks, setAllLinks] = useState(false);
  const [result, setResult] = useState<MeshJobResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const sourceTris = tris(source);
  const targetTris = Math.max(12, Math.round((sourceTris * percent) / 100));

  const job = useMemo(() => {
    if (method === "simplify") {
      return { op: "simplify" as const, simplify: { targetTriangles: targetTris } };
    }
    if (method === "decompose") {
      return {
        op: "decompose" as const,
        decompose: { maxHulls, concavity: concavity / 100, maxVerticesPerHull: maxVerts },
      };
    }
    return { op: "hull" as const };
  }, [method, targetTris, maxHulls, concavity, maxVerts]);

  // Recompute the preview when the settings change (debounced; stale replies are ignored).
  useEffect(() => {
    if (!sourceTris) {
      return;
    }
    let stale = false;
    setBusy(true);
    setError(null);
    const t = window.setTimeout(() => {
      runMeshJob({ ...job, positions: source })
        .then((r) => {
          if (!stale) {
            setResult(r);
          }
        })
        .catch((e: Error) => {
          if (!stale) {
            setError(e.message);
            setResult(null);
          }
        })
        .finally(() => {
          if (!stale) {
            setBusy(false);
          }
        });
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [job, source, sourceTris]);

  useEffect(() => {
    if (before.current && sourceTris) {
      drawSoups(before.current, [{ positions: source, color: [0.62, 0.68, 0.75, 1] }], 300, 210);
    }
  }, [source, sourceTris]);

  useEffect(() => {
    if (after.current && result) {
      drawSoups(
        after.current,
        result.parts.map((p, i) => ({ positions: p, color: PALETTE[i % PALETTE.length] })),
        300,
        210,
      );
    }
  }, [result]);

  const stats = useMemo(() => {
    if (!result || !sourceTris) {
      return null;
    }
    const outTris = result.parts.reduce((a, p) => a + tris(p), 0);
    const srcVol = massProperties(source)?.volume ?? 0;
    const outVol = result.parts.reduce((a, p) => a + (massProperties(p)?.volume ?? 0), 0);
    return {
      outTris,
      reduction: 1 - outTris / sourceTris,
      volumeChange: srcVol > 1e-12 ? outVol / srcVol - 1 : null,
    };
  }, [result, source, sourceTris]);

  if (!L) {
    return null;
  }

  const apply = async () => {
    const targets = allLinks ? meshLinks(app().model) : [L];
    const made = new Map<string, Float32Array[]>();
    try {
      for (const [i, T] of targets.entries()) {
        setApplying(`${T.name} (${i + 1}/${targets.length})`);
        const soup = linkVisualSoup(T);
        if (!soup.length) {
          continue;
        }
        const r = T.id === L.id && result ? result : await runMeshJob({ ...job, positions: soup });
        made.set(T.id, r.parts);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setApplying(null);
      return;
    }
    app().edit((m) => {
      for (const [id, parts] of made) {
        const T = linkById(m, id);
        if (!T) {
          continue;
        }
        const suffix = method === "simplify" ? "collision" : method === "hull" ? "hull" : "convex";
        T.collisions = parts.map((p, k): Collision => {
          const name = parts.length > 1 ? `${T.name}_${suffix}_${k}` : `${T.name}_${suffix}`;
          const asset = createMeshAsset(m, name, p, "generated", T.name);
          return {
            id: uid("col"),
            name: "",
            origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
            geometry: { type: "mesh", meshId: asset.id, scale: [1, 1, 1] },
          };
        });
      }
    });
    app().setView({ collisions: true });
    app().toast(
      `Collision geometry replaced on ${made.size} link${made.size === 1 ? "" : "s"}.`,
      "success",
    );
    app().closeDialog();
  };

  const linkCount = meshLinks(model).length;
  return (
    <Dialog
      title={`Simplify collision · ${L.name}`}
      icon={<Shield size={18} />}
      wide
      footer={
        <>
          {linkCount > 1 && (
            <CheckRow checked={allLinks} onChange={setAllLinks}>
              Apply to all {linkCount} links with meshes
            </CheckRow>
          )}
          <span className="grow" />
          {applying && <span className="muted">Working on {applying}…</span>}
          <button className="btn ghost" onClick={() => app().closeDialog()}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!result || busy || !!applying || !sourceTris}
            onClick={() => void apply()}
          >
            Replace collision
          </button>
        </>
      }
    >
      {!sourceTris ? (
        <div className="callout warn">
          This link has no mesh visual. Fit a box, cylinder or sphere from the inspector instead.
        </div>
      ) : (
        <>
          <Segmented
            value={method}
            onChange={setMethod}
            options={[
              {
                value: "simplify",
                label: "Simplified mesh",
                title: "Fewer triangles, same shape (quadric edge collapse)",
              },
              {
                value: "decompose",
                label: "Convex pieces",
                title: "Split into a few convex hulls; best for physics engines",
              },
              { value: "hull", label: "Convex hull", title: "One convex shape around everything" },
            ]}
          />
          <p className="dim" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
            {method === "simplify"
              ? "Collapses the edges whose removal changes the surface least, so silhouettes and flat faces survive while fine detail goes. Gazebo collides it as a triangle mesh; the preview here uses its convex hull."
              : method === "decompose"
                ? "Splits the part where it is most concave and wraps each piece in a convex hull. Every engine collides convex shapes quickly and exactly, so this keeps holes and overhangs that one hull would fill in."
                : "The tightest convex shape around the part. The fastest to simulate, but it fills in holes and gaps."}
          </p>
          <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
            {method === "simplify" && (
              <Field label="Keep" hint={`${targetTris.toLocaleString()} triangles`}>
                <div className="row">
                  <input
                    type="range"
                    min={1}
                    max={100}
                    value={percent}
                    aria-label="Percent of triangles to keep"
                    onChange={(e) => setPercent(Number(e.target.value))}
                  />
                  <span className="mono" style={{ width: 44 }}>
                    {percent}%
                  </span>
                </div>
              </Field>
            )}
            {method === "decompose" && (
              <>
                <Field label="Max pieces">
                  <NumberField
                    value={maxHulls}
                    min={1}
                    max={64}
                    precision={0}
                    onChange={(v) => setMaxHulls(Math.round(Math.min(64, Math.max(1, v))))}
                  />
                </Field>
                <Field
                  label="Concavity (%)"
                  title="Stop splitting a piece once it is this close to convex, as a percentage of the part's size."
                >
                  <NumberField
                    value={concavity}
                    min={0.1}
                    max={20}
                    precision={1}
                    onChange={(v) => setConcavity(Math.min(20, Math.max(0.1, v)))}
                  />
                </Field>
                <Field label="Vertices per piece">
                  <NumberField
                    value={maxVerts}
                    min={8}
                    max={255}
                    precision={0}
                    onChange={(v) => setMaxVerts(Math.round(Math.min(255, Math.max(8, v))))}
                  />
                </Field>
              </>
            )}
          </div>
          <div className="collision-previews">
            <figure>
              <canvas ref={before} style={{ width: 300, height: 210 }} />
              <figcaption>Visual · {sourceTris.toLocaleString()} triangles</figcaption>
            </figure>
            <figure>
              {busy && (
                <div className="preview-busy">
                  <Loader2 size={18} className="spin" />
                </div>
              )}
              <canvas ref={after} style={{ width: 300, height: 210, opacity: busy ? 0.4 : 1 }} />
              <figcaption>
                {stats && result
                  ? `${result.parts.length > 1 ? `${result.parts.length} pieces · ` : ""}${stats.outTris.toLocaleString()} triangles`
                  : "Collision"}
              </figcaption>
            </figure>
          </div>
          {stats && result && (
            <div className="stat-rows" style={{ fontSize: "var(--fs-sm)" }}>
              <div>
                <span className="muted">Triangles removed</span>
                <span className="mono">{(stats.reduction * 100).toFixed(1)}%</span>
              </div>
              {method === "simplify" && (
                <div>
                  <span className="muted">Largest deviation from the visual</span>
                  <span className="mono">{(result.maxError * 1000).toFixed(2)} mm</span>
                </div>
              )}
              {stats.volumeChange !== null && (
                <div>
                  <span className="muted">Volume change</span>
                  <span className="mono">
                    {stats.volumeChange >= 0 ? "+" : ""}
                    {(stats.volumeChange * 100).toFixed(1)}%
                  </span>
                </div>
              )}
              <div>
                <span className="muted">Computed in</span>
                <span className="mono">{result.ms.toFixed(0)} ms</span>
              </div>
            </div>
          )}
          {error && <div className="callout error">{error}</div>}
        </>
      )}
    </Dialog>
  );
}
