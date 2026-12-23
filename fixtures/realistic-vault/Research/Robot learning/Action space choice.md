---
tags:
  - research/robot-learning
---

## Options

Three candidates for the action parameterisation in our diffusion policy setup:

1. Absolute joint positions - direct, but might force the policy to learn unnecessary precision in uncontrolled joints
2. Delta end-effector pose (6D, rotation in 6D representation) - what most manipulation papers use, more stable for generalisation
3. End-effector velocity commands - closer to what the real controller wants, but requires integration and might amplify [[Control loop latency]]

The soft gripper adds a fourth dimension (width), which all three can handle, but delta EE is cleaner than absolute joint angles when the gripper dominates the task variation.

## What the papers do

Most recent manipulation work with diffusion (Diffusion Policy, DSINE, etc.) use delta EE pose. The argument is that it captures what the task semantically does - moving relative to objects - rather than exposing the robot's kinematic quirks. Velocity commands are less common because [[Control loop latency]] becomes a problem: if there's 140 ms round-trip, velocity integration drifts badly, which we've seen with the oscillation issues.

Absolute joints work fine for pick-and-place but struggle with generalisation to different configurations. Given that we're training on demos with the arm in various starting poses, absolute positions would require resampling trajectories into a canonical frame first, which is annoying.

| Action type | Pros | Cons |
|---|---|---|
| Absolute joints | Simple to implement | Poor generalisation, kinematic coupling |
| Delta EE pose | Standard, interpretable | Needs IK solver for commands |
| EE velocity | Controller-native | Sensitive to latency, integration drift |

## Decision

Going with delta end-effector pose next week. We have a working IK pipeline already (even if it's a bit temperamental), and the papers convincingly show better sample efficiency. The velocity approach would be interesting to revisit once we've sorted [[Control loop latency]], but for now the extra complexity isn't worth it.

Will need to check that our rotation representation doesn't break gradient flow through the diffusion loss. Also need to set up the action chunking properly - that's a separate ablation we should plan.

#research/robot-learning

See also: [[Diffusion policy basics]], [[Action chunking ablation plan]]
