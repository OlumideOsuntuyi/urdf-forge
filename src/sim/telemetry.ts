/** Live motor readings and motor-test state, kept apart from the app store so the physics
 * loop can update them without re-rendering the whole UI every frame. */
import { create } from "zustand";
import type { MotorSample } from "./motor";
import type { Finding, MotorTestConfig, TestMetrics, TestPoint } from "./motorTest";

export interface MotorTestRun {
  cfg: MotorTestConfig;
  /** Joint position (or velocity) when the test started. */
  start: number;
  t: number;
  points: TestPoint[];
  status: "running" | "done" | "cancelled";
  effort: number;
  velocityLimit: number;
  metrics?: TestMetrics;
  findings?: Finding[];
}

interface TelemetryState {
  samples: Record<string, MotorSample>;
  /** Highest |torque| / effort seen per joint since physics started. */
  peaks: Record<string, number>;
  test: MotorTestRun | null;
}

export const useTelemetry = create<TelemetryState>()(() => ({
  samples: {},
  peaks: {},
  test: null,
}));
