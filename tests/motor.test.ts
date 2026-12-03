import { beforeAll, describe, expect, it } from "vitest";
import { initPhysics, PhysicsSim } from "../src/sim/physics";
import { newLink, newModel, type Link, type RobotModel } from "../src/core/model";
import { availableTorque, DEFAULT_MOTOR, frictionTorque } from "../src/sim/motor";
import { analyzeTest, LEAD_IN, signalAt, type MotorTestConfig } from "../src/sim/motorTest";

beforeAll(async () => {
  await initPhysics();
});

/** A 1 kg, 0.4 m arm on a horizontal-axis shoulder, held level against gravity. */
function arm(effort: number, configure?: (L: Link) => void): RobotModel {
  const m = newModel("arm");
  const base = newLink("base");
  base.inertial = { ...base.inertial, auto: false, mass: 5 };
  const link = newLink("upper");
  link.parentId = base.id;
  link.origin = { xyz: [0, 0, 0.5], rpy: [0, 0, 0] };
  link.joint = {
    ...link.joint,
    type: "revolute",
    axis: [0, 1, 0],
    lower: -3,
    upper: 3,
    effort,
    velocity: 3,
  };
  link.inertial = {
    ...link.inertial,
    auto: false,
    mass: 1,
    com: [0.4, 0, 0],
    inertia: { ixx: 1e-3, iyy: 0.013, izz: 0.013, ixy: 0, iyz: 0, ixz: 0 },
  };
  link.drive = { mode: "servo", target: 0, sweep: false };
  configure?.(link);
  m.links.push(base, link);
  return m;
}

const opts = { fixedBase: true, gravity: true, stiffness: 1, damping: 1 };

function hold(model: RobotModel, seconds = 2) {
  const sim = new PhysicsSim(model, () => undefined, opts);
  for (let t = 0; t < seconds; t += 1 / 60) {
    sim.step(1 / 60);
  }
  const id = model.links[1].id;
  const out = { q: sim.jointPositions()[id], m: sim.motorSamples()[id] };
  sim.dispose();
  return out;
}

describe("motor model", () => {
  it("delivers stall torque at rest and less as it speeds up", () => {
    const dc = DEFAULT_MOTOR;
    expect(availableTorque(dc, 10, 2, 0, 1)).toBe(10);
    const atLimit = availableTorque(dc, 10, 2, 1.99, 1);
    expect(atLimit).toBeGreaterThan(0);
    expect(atLimit).toBeLessThan(5);
    expect(availableTorque(dc, 10, 2, 2.5, 1)).toBe(0);
    // Braking always has full torque.
    expect(availableTorque(dc, 10, 2, 1.9, -1)).toBe(10);
    expect(availableTorque({ ...dc, model: "ideal" }, 10, 2, 1.9, 1)).toBe(10);
    expect(frictionTorque(0.5, 0.1, -2)).toBeCloseTo(0.7);
  });

  it("a strong enough motor holds the arm level", () => {
    // Gravity torque: 1 kg × 9.81 × 0.4 m ≈ 3.9 N·m.
    const { q, m } = hold(arm(20));
    expect(Math.abs(q)).toBeLessThan(0.05);
    expect(Math.abs(m.torque)).toBeGreaterThan(3);
    expect(m.saturated).toBe(false);
  });

  it("an undersized motor saturates and the arm sags", () => {
    const { q, m } = hold(arm(1.5));
    expect(Math.abs(q)).toBeGreaterThan(0.5);
    expect(Math.abs(m.torque)).toBeLessThanOrEqual(1.5 + 1e-6);
    expect(m.saturated).toBe(true);
  });

  it("the integral gain removes the steady offset", () => {
    const weakGains = (L: Link) => (L.motor = { kp: 30, kd: 2 });
    const withoutI = hold(arm(20, weakGains), 4);
    const withI = hold(
      arm(20, (L) => (L.motor = { kp: 30, kd: 2, ki: 60 })),
      4,
    );
    expect(Math.abs(withoutI.q)).toBeGreaterThan(0.08);
    expect(Math.abs(withI.q)).toBeLessThan(Math.abs(withoutI.q) / 3);
  });

  it("joint friction holds a passive joint against a small load", () => {
    const sticky = hold(
      arm(20, (L) => {
        L.drive = { mode: "none", target: 0, sweep: false };
        L.joint.friction = 6;
      }),
      1,
    );
    const free = hold(
      arm(20, (L) => {
        L.drive = { mode: "none", target: 0, sweep: false };
      }),
      1,
    );
    expect(Math.abs(sticky.q)).toBeLessThan(0.05);
    expect(Math.abs(free.q)).toBeGreaterThan(0.5);
  });

  it("a light servo moves at its velocity limit, not faster", () => {
    const m = arm(12, (L) => {
      L.joint.axis = [0, 0, 1];
      L.joint.velocity = 1.2;
      L.inertial.com = [0, 0, 0.1];
      L.inertial.inertia = { ixx: 1.5e-3, iyy: 1.5e-3, izz: 8e-5, ixy: 0, iyz: 0, ixz: 0 };
    });
    const id = m.links[1].id;
    const sim = new PhysicsSim(m, () => undefined, opts);
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      sim.step(1 / 60, { [id]: 0.5 });
      peak = Math.max(peak, Math.abs(sim.motorSamples()[id].velocity));
    }
    const q = sim.jointPositions()[id];
    sim.dispose();
    expect(peak).toBeLessThan(1.2 * 1.15);
    expect(q).toBeCloseTo(0.5, 2);
  });

  it("wheels never exceed the velocity limit", () => {
    const m = arm(5, (L) => {
      L.joint.type = "continuous";
      L.joint.velocity = 4;
      L.inertial.com = [0, 0, 0];
      L.drive = { mode: "wheel", target: 50, sweep: false };
    });
    const { m: s } = hold(m, 2);
    expect(s.velocity).toBeGreaterThan(2);
    expect(s.velocity).toBeLessThanOrEqual(4.05);
  });
});

describe("motor test analysis", () => {
  const cfg: MotorTestConfig = {
    linkId: "x",
    signal: "step",
    amplitude: 1,
    frequency: 1,
    duration: 2,
    kind: "position",
  };

  it("generates the signal after the lead-in", () => {
    expect(signalAt(cfg, 0.5, 0)).toBe(0.5);
    expect(signalAt(cfg, 0.5, LEAD_IN + 0.1)).toBe(1.5);
    expect(signalAt({ ...cfg, signal: "sine" }, 0, LEAD_IN + 0.25)).toBeCloseTo(1);
  });

  it("measures a first-order step response", () => {
    const pts = [];
    for (let t = 0; t <= 2; t += 0.01) {
      const s = Math.max(0, t - LEAD_IN);
      const y = t < LEAD_IN ? 0 : 1 - Math.exp(-s / 0.1);
      pts.push({
        t,
        target: t < LEAD_IN ? 0 : 1,
        value: y,
        velocity: 0,
        torque: 1,
        limit: 10,
        saturated: false,
      });
    }
    const { metrics, findings } = analyzeTest(cfg, pts, 10, 3);
    // 10–90% rise of a first-order lag is 2.2 time constants.
    expect(metrics.riseTime).toBeCloseTo(0.22, 1);
    expect(metrics.overshoot).toBeLessThan(0.01);
    expect(metrics.steadyStateError).toBeLessThan(0.01);
    expect(findings[0].level).toBe("ok");
  });

  it("flags a saturated motor", () => {
    const pts = [];
    for (let t = 0; t <= 2; t += 0.01) {
      pts.push({
        t,
        target: 1,
        value: 0.2,
        velocity: 0,
        torque: 2,
        limit: 2,
        saturated: t >= LEAD_IN,
      });
    }
    const { findings } = analyzeTest(cfg, pts, 2, 3);
    expect(findings.some((f) => f.level === "bad")).toBe(true);
  });
});
