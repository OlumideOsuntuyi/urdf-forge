/**
 * Guided tours: short step-by-step walkthroughs that point at the real UI. A step can offer to
 * do its task ("Do it for me") and moves on by itself once the user has done it.
 */
import { create } from "zustand";
import { app } from "@/store/app";
import { useSettings } from "@/store/settings";
import { runCommand } from "@/commands/registry";
import { setMode } from "@/sim/controller";
import { hasJoint, type Link } from "@/core/model";
import { useTelemetry } from "@/sim/telemetry";

export interface TourStep {
  title: string;
  /** Markdown-style inline text: `code`, **bold**, <kbd>K</kbd>. Paragraphs split on "\n\n". */
  body: string;
  /** CSS selector of the element to point at; none centres the card. */
  target?: string;
  /** An action the tour can do for the user. */
  action?: { label: string; run: () => unknown };
  /** True once the step's task is done; the tour then moves on. */
  done?: () => boolean;
  /** Runs when the step opens (open a panel, select something). */
  enter?: () => void;
}

export interface Tour {
  id: string;
  title: string;
  summary: string;
  minutes: number;
  steps: TourStep[];
}

const selectedLink = (): Link | undefined => {
  const s = app().selection;
  return s && "linkId" in s ? app().model.links.find((l) => l.id === s.linkId) : undefined;
};

/** A link worth demonstrating with: the first moving joint, else the first link. */
function demoLink(): Link | undefined {
  const m = app().model;
  return (
    m.links.find((l) => hasJoint(m, l) && l.drive.mode === "servo") ??
    m.links.find((l) => hasJoint(m, l) && l.joint.type !== "fixed") ??
    m.links[0]
  );
}

function selectDemoLink() {
  const L = demoLink();
  if (L) {
    app().select({ kind: "link", linkId: L.id });
  }
}

function linkWithMesh(): Link | undefined {
  return app().model.links.find((l) => l.visuals.some((v) => v.geometry.type === "mesh"));
}

const ensureRobot = () => {
  if (!app().model.links.length) {
    void runCommand("file.sample");
  }
};

const showPanel = (side: "left" | "right" | "bottom") =>
  app().set("panels", { ...app().panels, [side]: true });

export const TOURS: Tour[] = [
  {
    id: "basics",
    title: "Getting started",
    summary: "Open a robot, inspect links and joints, move it, simulate it and export it.",
    minutes: 4,
    steps: [
      {
        title: "Welcome to URDF Forge",
        body: "URDF Forge turns CAD models into ROS 2 robot descriptions: **links** (rigid parts), **joints** (how they move), mass, collisions and sensors.\n\nThis tour uses the built-in sample rover. Every step points at the real control; press **Next** or just do the task.",
      },
      {
        title: "Open a robot",
        body: "Import STEP or STL with <kbd>Ctrl I</kbd>, drop files on the window, or start from a sample. Load the sample rover to follow along.",
        target: '[data-tour="welcome"], [data-tour="menus"]',
        action: { label: "Load the sample rover", run: () => runCommand("file.sample") },
        done: () => app().model.links.length > 1,
      },
      {
        title: "The link tree",
        body: "Each row is a link. Children hang off their parent through a joint. Drag a row onto another to re-parent it (it stays where it is in the world).\n\nClick a link to select it.",
        target: '[data-tour="robot-panel"]',
        enter: () => {
          ensureRobot();
          showPanel("left");
        },
        action: { label: "Select a link", run: selectDemoLink },
        done: () => !!selectedLink(),
      },
      {
        title: "The inspector",
        body: "Everything about the selected link: its **joint** (type, axis, limits, effort and velocity), visuals, collisions, mass and inertia, sensors, and how the preview drives it.\n\nNumbers accept maths and units: try `90deg` or `25mm`.",
        target: '[data-tour="inspector"]',
        enter: () => {
          showPanel("right");
          if (!selectedLink()) {
            selectDemoLink();
          }
        },
      },
      {
        title: "Move around",
        body: "Orbit with the left mouse button, pan with the right or middle button, zoom with the wheel. <kbd>.</kbd> frames the selection and <kbd>Home</kbd> the whole robot.\n\nThe tools on the left move links (<kbd>W</kbd>), rotate them (<kbd>E</kbd>) and mate faces (<kbd>F</kbd>); <kbd>T</kbd> switches between moving a link, its origin or a mesh.",
        target: '[data-tour="viewport"]',
      },
      {
        title: "Pose the joints",
        body: "**Pose** mode moves joints without physics. Sliders for every joint are in the **Joints** tab of the bottom panel; wheels and servos animate when you press play.",
        target: '[data-tour="mode-bar"]',
        action: {
          label: "Switch to Pose mode",
          run: async () => {
            await setMode("pose");
            showPanel("bottom");
            app().set("bottomTab", "joints");
          },
        },
        done: () => app().mode === "pose",
      },
      {
        title: "Run the physics",
        body: "**Physics** mode simulates the robot with gravity, contacts and motors that have real torque limits. Drive wheeled robots with <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd>; legged robots walk and arms cycle through poses.\n\nPick a test environment (ramps, stairs, rough terrain) with the globe button.",
        target: '[data-tour="mode-bar"]',
        action: { label: "Start physics", run: () => setMode("physics") },
        done: () => app().mode === "physics",
      },
      {
        title: "Check for problems",
        body: "The **Problems** tab lists anything that would break the exported package or the simulation: missing inertia, zero-size limits, duplicate names. Click a problem to select the link.",
        target: '[data-tour="bottom-panel"]',
        enter: () => {
          showPanel("bottom");
          app().set("bottomTab", "problems");
        },
      },
      {
        title: "Export a ROS 2 package",
        body: "**File → Export ROS 2 package** writes URDF, xacro, SDF, launch files, ros2_control and Gazebo configuration for Humble, Jazzy, Kilted, Lyrical or Rolling. Save your project as a `.forge` file to keep editing later.",
        target: '[data-tour="menus"]',
        action: { label: "Open the export dialog", run: () => runCommand("file.export") },
      },
      {
        title: "You're set",
        body: "Next, try the **Collisions and motors** tour from **Help → Guided tours**, or read the step-by-step tutorials in the docs. <kbd>Ctrl K</kbd> searches every command.",
        enter: () => {
          if (app().dialog?.id === "export") {
            app().closeDialog();
          }
        },
      },
    ],
  },
  {
    id: "collisions-motors",
    title: "Collisions and motors",
    summary:
      "Make light collision shapes from detailed meshes and check every motor can do its job.",
    minutes: 4,
    steps: [
      {
        title: "Why collisions matter",
        body: "Physics engines collide **collision** geometry, not what you see. A detailed CAD mesh with 200 000 triangles makes Gazebo crawl; a box or a few convex pieces simulate hundreds of times faster.\n\nThis tour simplifies a mesh and tests a motor.",
        enter: ensureRobot,
      },
      {
        title: "Show the collision shapes",
        body: "Turn on the collision overlay (<kbd>C</kbd>) to see what the physics engine sees, drawn over the visual.",
        target: '[data-tour="viewport"]',
        action: {
          label: "Show collisions",
          run: () => app().setView({ collisions: true }),
        },
        done: () => app().view.collisions,
      },
      {
        title: "Pick a part",
        body: "Select a link that has a mesh visual. Its **Collision** section in the inspector replaces the collision with a fitted box, cylinder, sphere, convex hull or simplified mesh in one click.",
        target: '[data-tour="collision-tools"]',
        enter: () => {
          void setMode("edit");
          showPanel("right");
          const L = linkWithMesh() ?? demoLink();
          if (L && !selectedLink()) {
            app().select({ kind: "link", linkId: L.id });
          }
        },
      },
      {
        title: "Simplify a mesh",
        body: "**Simplify collision…** reduces a mesh with quadric edge collapse (it keeps the shape and drops the detail you cannot feel), or splits it into a few **convex pieces**, which is what physics engines handle best. It shows triangle counts and the shape error before you apply.",
        target: '[data-tour="collision-tools"]',
        action: {
          label: "Open Simplify collision",
          run: () => runCommand("link.collision.simplifyDialog"),
        },
        done: () => app().dialog?.id === "collision",
      },
      {
        title: "Motor settings",
        body: "A joint's **effort** is its motor's stall torque and **velocity** its rated speed. Under **Drive and control** you choose the torque model (an ideal actuator, or a DC motor whose torque falls with speed), the gearbox's reflected inertia (armature) and the controller gains.",
        target: '[data-tour="motor-fields"]',
        enter: () => {
          if (app().dialog?.id === "collision") {
            app().closeDialog();
          }
          selectDemoLink();
          showPanel("right");
        },
      },
      {
        title: "Test a motor",
        body: "The **Motors** tab drives one joint with a step, sine, ramp or hold signal in the physics preview and plots target, position and torque. It reports rise time, overshoot, how often the motor hit its torque limit, and what to change.",
        target: '[data-tour="motors-tab"]',
        enter: () => {
          showPanel("bottom");
          app().set("bottomTab", "motors");
        },
        action: {
          label: "Run a step test",
          run: () => {
            showPanel("bottom");
            app().set("bottomTab", "motors");
            setTimeout(
              () => document.querySelector<HTMLButtonElement>('[data-tour="motor-run"]')?.click(),
              50,
            );
          },
        },
        done: () => useTelemetry.getState().test?.status === "done",
      },
      {
        title: "Read the result",
        body: "Red ticks under the chart mark where the motor gave all it had. If it saturates most of the time, raise the joint's effort, gear it down or lighten the link. The **Live readings** view shows every motor's torque while the robot moves.",
        target: '[data-tour="bottom-panel"]',
      },
    ],
  },
];

interface TourState {
  tourId: string | null;
  step: number;
}

export const useTour = create<TourState>()(() => ({ tourId: null, step: 0 }));

export function startTour(id: string) {
  const tour = TOURS.find((t) => t.id === id);
  if (!tour) {
    return;
  }
  if (app().dialog) {
    app().closeDialog();
  }
  useTour.setState({ tourId: id, step: 0 });
  tour.steps[0].enter?.();
}

export function goToStep(index: number) {
  const { tourId } = useTour.getState();
  const tour = TOURS.find((t) => t.id === tourId);
  if (!tour) {
    return;
  }
  if (index >= tour.steps.length) {
    endTour(true);
    return;
  }
  const step = Math.max(0, index);
  useTour.setState({ step });
  tour.steps[step].enter?.();
}

export function endTour(completed: boolean) {
  const { tourId } = useTour.getState();
  if (tourId) {
    const seen = useSettings.getState().toursSeen;
    if (!seen.includes(tourId)) {
      useSettings.getState().update({ toursSeen: [...seen, tourId] });
    }
  }
  useTour.setState({ tourId: null, step: 0 });
  if (completed) {
    app().toast("Tour finished. Help → Guided tours has more.", "success");
  }
}
