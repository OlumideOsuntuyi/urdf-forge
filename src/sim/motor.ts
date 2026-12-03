/**
 * Actuator model for the physics preview. A joint's URDF `effort` is the motor's stall torque
 * (or force, on prismatic joints) and `velocity` its rated speed. `damping` (viscous) and
 * `friction` (Coulomb) from URDF <dynamics> act on every moving joint, driven or not.
 *
 * Two torque models:
 * - "ideal": full effort at any speed below the velocity limit, none above it (what Gazebo's
 *   joint limits do).
 * - "dc": a brushed/brushless DC motor behind a gearbox. Available torque falls linearly from
 *   stall at rest to zero at the no-load speed, and the velocity limit still caps speed.
 *   Braking (torque against the motion) always has the full stall torque.
 */
import type { Link, MotorSpec } from "@/core/model";

export type { MotorSpec };

export const DEFAULT_MOTOR: MotorSpec = {
  model: "dc",
  noLoadFactor: 1.5,
  armature: 0,
  kp: 0,
  kd: 0,
  ki: 0,
};

export function motorOf(L: Link): MotorSpec {
  return { ...DEFAULT_MOTOR, ...L.motor };
}

export interface MotorGains {
  kp: number;
  kd: number;
  ki: number;
}

/**
 * Controller gains. Automatic gains behave like a hobby servo: full effort at about 3 degrees
 * (or 3 mm) of error and damping proportional to the effort. The stiffness and damping
 * multipliers come from the simulation options.
 */
export function motorGains(
  spec: MotorSpec,
  effort: number,
  stiffness = 1,
  damping = 1,
): MotorGains {
  const e = Math.max(effort, 0.1);
  return {
    kp: (spec.kp > 0 ? spec.kp : e / 0.05) * stiffness,
    kd: (spec.kd > 0 ? spec.kd : e * 0.5) * damping,
    ki: spec.ki,
  };
}

/**
 * Torque the motor can deliver at joint speed `omega` when asked for torque in direction
 * `sign` (+1 or -1). Motoring (torque along the motion) follows the torque model; braking
 * always has the full stall torque.
 */
export function availableTorque(
  spec: MotorSpec,
  effort: number,
  velocityLimit: number,
  omega: number,
  sign: number,
): number {
  const stall = Math.max(effort, 0);
  const motoring = sign * omega > 0;
  if (!motoring) {
    return stall;
  }
  const speed = Math.abs(omega);
  const vmax = velocityLimit > 0 ? velocityLimit : Infinity;
  if (speed >= vmax) {
    return 0;
  }
  if (spec.model === "ideal" || !Number.isFinite(vmax)) {
    return stall;
  }
  const noLoad = vmax * Math.max(spec.noLoadFactor, 1);
  return stall * Math.max(0, 1 - speed / noLoad);
}

/** Torque lost to the joint's own friction at speed `omega` (Coulomb plus viscous). */
export function frictionTorque(friction: number, damping: number, omega: number): number {
  return Math.max(friction, 0) + Math.max(damping, 0) * Math.abs(omega);
}

/** One motor's state after a physics step. Torque is the controller's estimate. */
export interface MotorSample {
  /** Joint position (rad or m). */
  position: number;
  /** Joint velocity (rad/s or m/s). */
  velocity: number;
  /** What the controller is tracking: a position for servos, a velocity for wheels. */
  target: number;
  kind: "position" | "velocity" | "passive";
  /** Torque (N·m) or force (N) the motor applies. */
  torque: number;
  /** Most the motor could apply at this speed, after friction. */
  limit: number;
  /** Stall torque (the joint's effort limit). */
  effort: number;
  velocityLimit: number;
  saturated: boolean;
  /** Mechanical power, W (positive when the motor drives the joint). */
  power: number;
}
