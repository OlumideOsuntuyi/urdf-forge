# Tutorial 8: Light collisions and motors that can do the job

A CAD part makes a beautiful visual and a terrible collision shape: tens of thousands of
triangles that the physics engine has to test every step. And a joint whose motor is too weak
looks fine in the editor and sags the moment gravity is on. This tutorial fixes both.

**You will learn to:** simplify collision meshes, split a part into convex pieces, choose a
motor model, run a motor step test, read its results and tune the gains.

**Time:** about 20 minutes. There is also an interactive version: **Help → Guided tours →
Collisions and motors**.

## Part A: collision geometry

### See what the physics engine sees

1. Open a robot with mesh visuals: your own, or **File → Browse sample robots**.
2. Press <kbd>C</kbd> (**View → Collision geometry**). Collision shapes are drawn over the
   visuals.
3. Select a link. The **Collision** section of the inspector lists its collision elements.

### Pick the right kind of shape

| Shape           | Speed     | Accuracy                  | Use it for                               |
| --------------- | --------- | ------------------------- | ---------------------------------------- |
| Box, cylinder   | Fastest   | Rough                     | Chassis, plates, wheels, links of an arm |
| Convex hull     | Very fast | Fills holes and gaps      | Compact, mostly convex parts             |
| Convex pieces   | Fast      | Keeps holes and overhangs | Brackets, grippers, frames, U-shapes     |
| Simplified mesh | Moderate  | Close to the visual       | Terrain, parts that must touch precisely |
| Copy of visual  | Slow      | Exact                     | Rarely worth it                          |

The chips in the **Collision** section fit a primitive or a hull in one click. For the last
two, click **Simplify…** (or **Robot → Simplify collision…**).

### Simplify a mesh

1. In **Simplify collision**, choose **Simplified mesh**.
2. Drag **Keep** down. The preview on the right updates as you go; the numbers below show how
   many triangles were removed, the largest deviation from the visual surface and the change
   in volume.
3. A good collision mesh is usually 2–10% of the visual's triangles with a deviation of a few
   millimetres. Click **Replace collision**.

How it works: quadric error metric simplification (Garland and Heckbert). Every vertex keeps
a small matrix that measures its distance to the planes of the triangles around it; the
algorithm repeatedly collapses the edge whose removal moves the surface least. Flat areas
collapse first and sharp edges and silhouettes survive. Triangles that would flip are
refused, and open boundaries stay where they are.

### Split a part into convex pieces

1. Choose **Convex pieces**.
2. **Max pieces** caps how many hulls you get; **Concavity** says how close to convex a piece
   must be before it stops splitting (a percentage of the part's size); **Vertices per piece**
   keeps each hull light.
3. Each coloured piece in the preview becomes one `<collision>` element. Click
   **Replace collision**.

Physics engines collide convex shapes quickly and exactly. A U-shaped bracket wrapped in one
hull becomes a solid block; three convex pieces keep the slot open, so a pin can go through
it.

Tick **Apply to all links with meshes** to process the whole robot with the same settings.
Every change is one undo step.

## Part B: motors

### What the physics preview models

A joint's URDF limits describe its actuator:

- **effort**: the stall torque (N·m), or force (N) on a prismatic joint.
- **velocity**: the rated speed. The motor never drives the joint faster.
- **damping** and **friction** (from `<dynamics>`): viscous and Coulomb friction, applied to
  every moving joint, driven or not. A passive joint with friction holds its pose until the
  load overcomes it.

Under **Drive and control → Motor** in the inspector:

- **Torque model.** _Ideal_ gives full effort at any speed below the velocity limit (what
  Gazebo's limits do). _DC motor_ lets the torque fall linearly from stall at rest to zero at
  the **no-load speed** (a multiple of the velocity limit), which is how a real geared motor
  behaves: it cannot deliver full torque at full speed.
- **Armature**: the rotor's inertia times the gear ratio squared. A 100:1 gearbox makes a
  rotor of 1×10⁻⁶ kg·m² feel like 0.01 kg·m² at the joint, often more than the link itself.
- **Kp, Kd, Ki**: the position controller. Leave Kp and Kd at 0 for automatic gains (full
  effort at about 3° of error). Ki removes the offset gravity leaves; it only integrates while
  the motor is not at its limit, so it cannot wind up.

### Run a step test

1. Select a servo joint, for example the shoulder of an arm.
2. Click **Test this motor…** in the inspector, or **Simulate → Motor test**. The **Motors**
   tab opens in the bottom panel.
3. Choose **Step**, a size of 30° and 3 seconds. Leave **Pin the base** on so the robot
   cannot fall over and spoil the measurement.
4. Click **Run test**. The robot switches to physics, settles for a moment, and the joint
   follows the step.

The chart shows the target (dashed), the joint position, and the torque as a fraction of the
effort limit (shaded). Red ticks mark samples where the motor gave everything it had.

### Read the results

| Result        | What it means                                                       |
| ------------- | ------------------------------------------------------------------- |
| Rise time     | 10% to 90% of the step. Long: weak motor, heavy load or low Kp.     |
| Overshoot     | How far past the target it swung. Over 15%: raise Kd or lower Kp.   |
| Settling (2%) | When it stopped moving around the target.                           |
| Final error   | Where it ended up. Gravity leaves an offset; add Ki or more effort. |
| At limit      | Share of the test at full torque. Over half: the motor is too weak. |

The panel turns these into plain advice. If the motor saturates most of the time, raise the
joint's effort limit (a bigger motor or a higher gear ratio), or make the link lighter.

Other signals:

- **Sine sweep** checks it can follow motion at a given frequency; lag means not enough
  torque or bandwidth.
- **Ramp** moves slowly through the range: watch the torque to find the pose where gravity
  loads the joint most.
- **Hold** keeps the current pose: the torque is the gravity load, the cheapest way to size a
  motor.
- Wheels run a **speed step** instead, which shows how quickly they reach speed and whether
  the DC curve lets them reach it at all.

### Watch every motor at once

Switch the **Motors** tab to **Live readings** while the physics runs. Each actuated joint
shows its target, position, speed, torque bar (orange above 80%, red at the limit), the peak
seen so far and its mechanical power. Drive a mobile robot up the ramp environment and watch
the wheel torques climb.

## What you have now

Collision geometry that simulates quickly without losing the shape that matters, and motors
you have checked against the loads they will see. Export the package (tutorial 5) and the
collisions go with it; the motor settings stay in the `.forge` project, because URDF has no
place for them.
