import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Play, Square, XCircle } from "lucide-react";
import { app, useApp } from "@/store/app";
import { hasJoint, jointName, linkById, type Link, type RobotModel } from "@/core/model";
import { useTelemetry, type MotorTestRun } from "@/sim/telemetry";
import { cancelMotorTest, setMode, simOptions, startMotorTest } from "@/sim/controller";
import { LEAD_IN, type MotorTestConfig, type TestSignal } from "@/sim/motorTest";
import { CheckRow, NumberField, Segmented, Select } from "./controls";

const DEG = 180 / Math.PI;

function actuated(model: RobotModel): Link[] {
  return model.links.filter(
    (l) =>
      hasJoint(model, l) &&
      (l.joint.type === "revolute" ||
        l.joint.type === "continuous" ||
        l.joint.type === "prismatic"),
  );
}

/** Show a joint value in readable units: degrees, millimetres, or per-second rates. */
function fmt(L: Link, v: number, kind: "position" | "velocity" | "passive"): string {
  const angular = L.joint.type !== "prismatic";
  if (kind === "velocity") {
    return angular ? `${v.toFixed(2)} rad/s` : `${v.toFixed(3)} m/s`;
  }
  return angular ? `${(v * DEG).toFixed(1)}°` : `${(v * 1000).toFixed(1)} mm`;
}

export function MotorsPanel() {
  const [view, setView] = useState<"test" | "live">("test");
  return (
    <div className="motors">
      <div className="motors-head">
        <Segmented
          value={view}
          options={[
            { value: "test", label: "Motor test" },
            { value: "live", label: "Live readings" },
          ]}
          onChange={setView}
        />
        <span className="muted motors-note">
          Effort is the stall torque; speed and friction come from the joint&apos;s limits and
          dynamics. Motor model and gains are in the inspector under Drive and control.
        </span>
      </div>
      {view === "test" ? <MotorTest /> : <LiveTable />}
    </div>
  );
}

function LiveTable() {
  const model = useApp((s) => s.model);
  const mode = useApp((s) => s.mode);
  const { samples, peaks } = useTelemetry();
  const joints = actuated(model);
  if (mode !== "physics") {
    return (
      <div className="empty">
        Motor readings come from the physics preview.
        <button className="btn sm" onClick={() => setMode("physics")}>
          <Play size={13} /> Start physics
        </button>
      </div>
    );
  }
  return (
    <div className="table-scroll">
      <table className="table motor-table">
        <thead>
          <tr>
            <th>Joint</th>
            <th>Mode</th>
            <th>Target</th>
            <th>Actual</th>
            <th>Speed</th>
            <th style={{ width: "30%" }}>Torque / effort</th>
            <th>Peak</th>
            <th>Power</th>
          </tr>
        </thead>
        <tbody>
          {joints.map((L) => {
            const m = samples[L.id];
            if (!m) {
              return null;
            }
            const ratio = Math.min(1, Math.abs(m.torque) / m.effort);
            const unit = L.joint.type === "prismatic" ? "N" : "N·m";
            return (
              <tr
                key={L.id}
                onClick={() => app().select({ kind: "link", linkId: L.id })}
                style={{ cursor: "pointer" }}
              >
                <td className="jn-cell" title={jointName(L)}>
                  {jointName(L)}
                </td>
                <td className="muted">{m.kind}</td>
                <td className="mono">{m.kind === "passive" ? "–" : fmt(L, m.target, m.kind)}</td>
                <td className="mono">
                  {fmt(L, m.kind === "velocity" ? m.velocity : m.position, m.kind)}
                </td>
                <td className="mono">{fmt(L, m.velocity, "velocity")}</td>
                <td>
                  <div className="torque-bar" title={`${m.torque.toFixed(3)} ${unit}`}>
                    <span
                      className={m.saturated ? "sat" : ratio > 0.8 ? "high" : ""}
                      style={{ width: `${ratio * 100}%` }}
                    />
                    <b>
                      {Math.abs(m.torque).toFixed(2)} / {m.effort.toFixed(2)} {unit}
                    </b>
                  </div>
                </td>
                <td className="mono">{Math.round((peaks[L.id] ?? 0) * 100)}%</td>
                <td className="mono">{m.power.toFixed(1)} W</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function defaultAmplitude(L: Link, kind: "position" | "velocity"): number {
  if (kind === "velocity") {
    const v = L.joint.velocity > 0 && L.joint.velocity < 1e3 ? L.joint.velocity : 10;
    return Math.min(v * 0.8, 10);
  }
  if (L.joint.type === "continuous") {
    return Math.PI / 4;
  }
  const range = L.joint.upper - L.joint.lower;
  const cap = L.joint.type === "prismatic" ? 0.05 : Math.PI / 6;
  return Math.max(Math.min(range * 0.4, cap), 1e-3);
}

function MotorTest() {
  const model = useApp((s) => s.model);
  const selection = useApp((s) => s.selection);
  const test = useTelemetry((s) => s.test);
  const joints = actuated(model);
  const selected = selection && "linkId" in selection ? selection.linkId : null;
  const [linkId, setLinkId] = useState<string>(
    () => joints.find((l) => l.id === selected)?.id ?? joints[0]?.id ?? "",
  );
  const L = linkById(model, linkId) ?? joints[0];
  const velocityJoint = L?.drive.mode === "wheel";
  const kind: "position" | "velocity" = velocityJoint ? "velocity" : "position";
  const [signal, setSignal] = useState<TestSignal>("step");
  const [amplitude, setAmplitude] = useState(() => (L ? defaultAmplitude(L, kind) : 0.5));
  const [frequency, setFrequency] = useState(0.5);
  const [duration, setDuration] = useState(3);
  const [fixedBase, setFixedBase] = useState(simOptions.fixedBase || !velocityJoint);

  // Follow the selection in the link tree.
  useEffect(() => {
    if (selected && joints.some((l) => l.id === selected) && selected !== linkId) {
      setLinkId(selected);
      const S = linkById(model, selected)!;
      setAmplitude(defaultAmplitude(S, S.drive.mode === "wheel" ? "velocity" : "position"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  if (!L) {
    return (
      <div className="empty">
        No motorised joints. Give a link a revolute, continuous or prismatic joint to test its
        motor.
      </div>
    );
  }
  const angular = L.joint.type !== "prismatic";
  const running = test?.status === "running";
  const cfg: MotorTestConfig = { linkId: L.id, signal, amplitude, frequency, duration, kind };

  return (
    <div className="motor-test">
      <div className="motor-form">
        <Select
          value={L.id}
          options={joints.map((l) => ({ value: l.id, label: jointName(l) }))}
          onChange={(v) => {
            setLinkId(v);
            const S = linkById(model, v)!;
            setAmplitude(defaultAmplitude(S, S.drive.mode === "wheel" ? "velocity" : "position"));
          }}
        />
        <Select
          value={signal}
          options={[
            { value: "step", label: kind === "velocity" ? "Speed step" : "Step" },
            { value: "sine", label: "Sine sweep" },
            { value: "ramp", label: "Ramp" },
            { value: "hold", label: "Hold (gravity load)" },
          ]}
          onChange={setSignal}
        />
        {signal !== "hold" && (
          <label className="mini-field">
            <span>{signal === "sine" ? "Amplitude" : signal === "ramp" ? "Travel" : "Size"}</span>
            <NumberField
              value={amplitude}
              unit={kind === "velocity" ? (angular ? "radps" : "mps") : angular ? "deg" : "m"}
              onChange={setAmplitude}
            />
          </label>
        )}
        {signal === "sine" && (
          <label className="mini-field">
            <span>Frequency</span>
            <NumberField value={frequency} unit="hz" min={0.05} onChange={setFrequency} />
          </label>
        )}
        <label className="mini-field">
          <span>Duration (s)</span>
          <NumberField value={duration} min={0.5} max={30} onChange={setDuration} />
        </label>
        <CheckRow checked={fixedBase} onChange={setFixedBase}>
          Pin the base
        </CheckRow>
        {running ? (
          <button className="btn sm" onClick={() => cancelMotorTest()}>
            <Square size={13} /> Stop
          </button>
        ) : (
          <button
            className="btn sm primary"
            data-tour="motor-run"
            onClick={() => startMotorTest(cfg, fixedBase)}
          >
            <Play size={13} /> Run test
          </button>
        )}
      </div>
      <ResponseChart run={test?.cfg.linkId === L.id ? test : null} link={L} />
      <Findings run={test?.cfg.linkId === L.id ? test : null} link={L} />
    </div>
  );
}

function ResponseChart({ run, link: L }: { run: MotorTestRun | null; link: Link }) {
  const W = 600;
  const H = 170;
  const paths = useMemo(() => {
    const pts = run?.points ?? [];
    if (pts.length < 2 || !run) {
      return null;
    }
    const t1 = Math.max(run.cfg.duration, pts[pts.length - 1].t);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      lo = Math.min(lo, p.value, p.target);
      hi = Math.max(hi, p.value, p.target);
    }
    const pad = Math.max((hi - lo) * 0.12, 1e-3);
    lo -= pad;
    hi += pad;
    const x = (t: number) => (t / t1) * W;
    const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
    const ty = (r: number) => H - Math.max(0, Math.min(1, r)) * H;
    const line = (f: (p: (typeof pts)[0]) => number) =>
      pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${f(p).toFixed(1)}`).join("");
    const torque =
      `M0,${H}` +
      pts
        .map((p) => `L${x(p.t).toFixed(1)},${ty(Math.abs(p.torque) / run.effort).toFixed(1)}`)
        .join("") +
      `L${x(pts[pts.length - 1].t).toFixed(1)},${H}Z`;
    const sat = pts.filter((p) => p.saturated).map((p) => x(p.t));
    return {
      target: line((p) => y(p.target)),
      value: line((p) => y(p.value)),
      torque,
      sat,
      lo,
      hi,
      t1,
      lead: x(LEAD_IN),
    };
    // The test appends to `points` in place and publishes a new `run` object as it goes.
  }, [run]);
  const kind = run?.cfg.kind ?? "position";
  return (
    <div className="response-chart">
      {paths ? (
        <>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="Response"
          >
            <path d={paths.torque} className="ln-torque" />
            {paths.sat.map((sx, i) => (
              <line key={i} x1={sx} x2={sx} y1={H - 4} y2={H} className="ln-sat" />
            ))}
            <line x1={paths.lead} x2={paths.lead} y1={0} y2={H} className="ln-lead" />
            <path d={paths.target} className="ln-target" />
            <path d={paths.value} className="ln-value" />
          </svg>
          <div className="chart-legend">
            <span className="k k-target">target</span>
            <span className="k k-value">{kind === "velocity" ? "speed" : "position"}</span>
            <span className="k k-torque">torque / effort</span>
            <span className="k k-sat">saturated</span>
            <span className="grow" />
            <span className="muted mono chart-range">
              {fmt(L, paths.lo, kind)} … {fmt(L, paths.hi, kind)} · {paths.t1.toFixed(1)} s
            </span>
          </div>
        </>
      ) : (
        <div className="empty" style={{ height: "100%" }}>
          Pick a joint and a test signal, then run the test. The robot switches to the physics
          preview and the joint follows the signal with its real motor limits.
        </div>
      )}
    </div>
  );
}

function Findings({ run, link: L }: { run: MotorTestRun | null; link: Link }) {
  if (!run) {
    return <div className="motor-findings muted">Results appear here after a test.</div>;
  }
  if (run.status === "running") {
    return (
      <div className="motor-findings muted">
        Testing… {run.t.toFixed(1)} / {run.cfg.duration.toFixed(1)} s
      </div>
    );
  }
  if (run.status === "cancelled" || !run.metrics) {
    return <div className="motor-findings muted">Test stopped.</div>;
  }
  const m = run.metrics;
  const unit = L.joint.type === "prismatic" ? "N" : "N·m";
  const rows: [string, string][] = [
    ["Peak torque", `${m.peakTorque.toFixed(2)} ${unit} (${Math.round(m.peakTorqueRatio * 100)}%)`],
    ["At limit", `${Math.round(m.saturation * 100)}% of the time`],
    [
      "Peak speed",
      `${fmt(L, m.peakVelocity, "velocity")}${m.peakVelocityRatio ? ` (${Math.round(m.peakVelocityRatio * 100)}%)` : ""}`,
    ],
  ];
  if (m.riseTime !== null) {
    rows.push(["Rise time", `${(m.riseTime * 1000).toFixed(0)} ms`]);
  }
  if (m.overshoot !== null) {
    rows.push(["Overshoot", `${(m.overshoot * 100).toFixed(1)}%`]);
  }
  if (m.settlingTime !== null) {
    rows.push(["Settling (2%)", `${m.settlingTime.toFixed(2)} s`]);
  }
  rows.push(["Final error", fmt(L, m.steadyStateError, run.cfg.kind)]);
  return (
    <div className="motor-findings">
      <div className="stat-rows">
        {rows.map(([k, v]) => (
          <div key={k}>
            <span className="muted">{k}</span>
            <span className="mono">{v}</span>
          </div>
        ))}
      </div>
      {run.findings?.map((f, i) => (
        <div key={i} className="finding">
          {f.level === "ok" ? (
            <CheckCircle2 size={14} style={{ color: "var(--ok)" }} />
          ) : f.level === "warn" ? (
            <AlertTriangle size={14} style={{ color: "var(--warn)" }} />
          ) : (
            <XCircle size={14} style={{ color: "var(--danger)" }} />
          )}
          <span>{f.text}</span>
        </div>
      ))}
    </div>
  );
}

export function openMotorTest() {
  app().set("panels", { ...app().panels, bottom: true });
  app().set("bottomTab", "motors");
}
