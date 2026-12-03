/**
 * Motor tests: drive one joint with a test signal in the physics preview, record how it
 * responds, and judge whether its motor and gains are up to the job. Signal generation and
 * analysis are pure so they can be tested without a physics world.
 */

export type TestSignal = "step" | "sine" | "ramp" | "hold";

export interface MotorTestConfig {
  linkId: string;
  signal: TestSignal;
  /** Step size, sine amplitude or ramp travel (rad, m, or rad/s / m/s for wheels). */
  amplitude: number;
  /** Sine frequency, Hz. */
  frequency: number;
  /** Seconds. */
  duration: number;
  /** "position" for servo-like joints, "velocity" for wheels. */
  kind: "position" | "velocity";
}

export interface TestPoint {
  t: number;
  target: number;
  /** Position for position tests, velocity for velocity tests. */
  value: number;
  velocity: number;
  torque: number;
  limit: number;
  saturated: boolean;
}

/** Seconds of settling before the test signal starts, so the response starts from rest. */
export const LEAD_IN = 0.25;

/** The test's command at time `t` (seconds since the test started), around `start`. */
export function signalAt(cfg: MotorTestConfig, start: number, t: number): number {
  if (t < LEAD_IN || cfg.signal === "hold") {
    return start;
  }
  const s = t - LEAD_IN;
  const span = Math.max(cfg.duration - LEAD_IN, 1e-3);
  switch (cfg.signal) {
    case "step":
      return start + cfg.amplitude;
    case "sine":
      return start + cfg.amplitude * Math.sin(2 * Math.PI * cfg.frequency * s);
    case "ramp":
      return start + cfg.amplitude * Math.min(1, s / (span * 0.6));
    default:
      return start;
  }
}

export interface TestMetrics {
  /** 10% to 90% of the step, seconds (step only). */
  riseTime: number | null;
  /** Peak beyond the target as a fraction of the step (step only). */
  overshoot: number | null;
  /** Time until the response stays within 2% of the step (step only). */
  settlingTime: number | null;
  /** Mean |target - value| over the last 15% of the test. */
  steadyStateError: number;
  /** Root-mean-square tracking error after the lead-in. */
  rmsError: number;
  peakTorque: number;
  /** Peak torque as a fraction of the effort limit. */
  peakTorqueRatio: number;
  /** Fraction of samples where the motor gave all it had. */
  saturation: number;
  peakVelocity: number;
  /** Peak velocity as a fraction of the velocity limit (0 when there is no limit). */
  peakVelocityRatio: number;
}

export interface Finding {
  level: "ok" | "warn" | "bad";
  text: string;
}

export function analyzeTest(
  cfg: MotorTestConfig,
  points: TestPoint[],
  effort: number,
  velocityLimit: number,
): { metrics: TestMetrics; findings: Finding[] } {
  const active = points.filter((p) => p.t >= LEAD_IN);
  const start = points.find((p) => p.t >= LEAD_IN * 0.9)?.value ?? points[0]?.value ?? 0;
  const tail = active.slice(Math.floor(active.length * 0.85));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const steadyStateError = mean(tail.map((p) => Math.abs(p.target - p.value)));
  const rmsError = Math.sqrt(mean(active.map((p) => (p.target - p.value) ** 2)));
  const peakTorque = Math.max(0, ...points.map((p) => Math.abs(p.torque)));
  const peakVelocity = Math.max(0, ...points.map((p) => Math.abs(p.velocity)));
  const saturation = active.length ? active.filter((p) => p.saturated).length / active.length : 0;
  const finiteLimit = velocityLimit > 0 && velocityLimit < 1e3;

  let riseTime: number | null = null;
  let overshoot: number | null = null;
  let settlingTime: number | null = null;
  if (cfg.signal === "step" && active.length > 2 && Math.abs(cfg.amplitude) > 1e-9) {
    const step = cfg.amplitude;
    const frac = (p: TestPoint) => (p.value - start) / step;
    const t10 = active.find((p) => frac(p) >= 0.1)?.t;
    const t90 = active.find((p) => frac(p) >= 0.9)?.t;
    riseTime = t10 !== undefined && t90 !== undefined ? t90 - t10 : null;
    overshoot = Math.max(0, Math.max(...active.map(frac)) - 1);
    const band = 0.02;
    let lastOut = -1;
    active.forEach((p, i) => {
      if (Math.abs(frac(p) - 1) > band) {
        lastOut = i;
      }
    });
    settlingTime = lastOut < active.length - 1 ? active[lastOut + 1].t - LEAD_IN : null;
  }

  const metrics: TestMetrics = {
    riseTime,
    overshoot,
    settlingTime,
    steadyStateError,
    rmsError,
    peakTorque,
    peakTorqueRatio: effort > 0 ? peakTorque / effort : 0,
    saturation,
    peakVelocity,
    peakVelocityRatio: finiteLimit ? peakVelocity / velocityLimit : 0,
  };
  return { metrics, findings: judge(cfg, metrics) };
}

function judge(cfg: MotorTestConfig, m: TestMetrics): Finding[] {
  const out: Finding[] = [];
  const amp = Math.abs(cfg.amplitude) || 1;
  if (m.saturation > 0.5) {
    out.push({
      level: "bad",
      text: `The motor was at its torque limit ${Math.round(m.saturation * 100)}% of the time. Raise the joint's effort limit, gear it down, or lighten what it moves.`,
    });
  } else if (m.saturation > 0.1) {
    out.push({
      level: "warn",
      text: `The motor hit its torque limit ${Math.round(m.saturation * 100)}% of the time. It works, with little margin.`,
    });
  }
  if (m.peakVelocityRatio > 0.97) {
    out.push({
      level: "warn",
      text: "The joint reached its velocity limit, so the motor's speed set the pace.",
    });
  }
  if (m.overshoot !== null && m.overshoot > 0.15) {
    out.push({
      level: "warn",
      text: `Overshoot of ${Math.round(m.overshoot * 100)}%. Raise the damping gain (Kd) or lower the stiffness (Kp).`,
    });
  }
  const relErr = m.steadyStateError / amp;
  if (cfg.signal !== "sine" && relErr > 0.05) {
    out.push({
      level: relErr > 0.25 ? "bad" : "warn",
      text: `It settled ${Math.round(relErr * 100)}% short of the target. ${
        m.saturation > 0.5
          ? "The motor is too weak to hold it there."
          : "Add an integral gain (Ki) or raise Kp to remove the offset (usually gravity or friction)."
      }`,
    });
  }
  if (m.settlingTime === null && cfg.signal === "step" && m.saturation <= 0.5 && relErr <= 0.05) {
    out.push({
      level: "warn",
      text: "The response did not settle within the test; run it longer.",
    });
  }
  if (cfg.signal === "sine" && m.rmsError / amp > 0.3) {
    out.push({
      level: "warn",
      text: "The joint lags the sine badly. Lower the frequency or give the motor more torque.",
    });
  }
  if (!out.length) {
    out.push({
      level: "ok",
      text: `Tracks well, using at most ${Math.round(m.peakTorqueRatio * 100)}% of the effort limit.`,
    });
  }
  return out;
}
