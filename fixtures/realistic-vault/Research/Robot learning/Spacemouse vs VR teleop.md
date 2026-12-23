---
id: sf94w9qef8
tags:
  - research/robot-learning
---

## Spacemouse

Tried the 3Dconnexion setup for a solid week. Dead smooth, zero jitter. The six-DOF control is intuitive once you're used to it, translational and rotational axes feel natural. But Christ, it's slow. Even with scaling tweaked up, there's a lag in my intention to movement. Tried it for the grasp-and-place task and kept second-guessing myself mid-trajectory. Also the learning curve is real; took three days before I stopped overshooting rotations.

The main advantage: fatigue. You can sit there for hours. Relevant when we're aiming for the 50-demo target per task as discussed with Marta for [[Teleop data collection setup]].

## VR controllers

Meta Quest 3 with the lab's custom shoulder strap. Immediate, responsive, your hand moves, the gripper moves. No perceptual lag. Much faster data collection. I did fifteen demos of the same task in an afternoon where Spacemouse would have taken twice as long.

Problem: contact. Near the table or when fingers have to be precise, the controllers jitter just enough to corrupt the trajectory. The contact-rich tasks (insertion, soft manipulation) are where I notice it most. And my neck gets tired after ninety minutes. The immersion is tiring in a way I didn't expect, constant proprioceptive attention.

Quick test: filtering the controller inputs post-hoc reduced jitter by 30%, which is worth exploring.

| Method | Speed | Smoothness | Fatigue | Contact tasks |
|--------|-------|-----------|---------|----------------|
| Spacemouse | Slow | Excellent | Low | Fair |
| VR | Fast | Good (with filter) | High | Poor (raw) |

## Decision for now

Going VR-primary but with preprocessing. The speed gain matters more than I thought, we'll iterate faster, catch issues earlier. The jitter near contact is solvable with Gaussian filtering on the controller quaternions. Will test that this week with Tom and Wei on the soft gripper trials.

Spacemouse as backup for high-precision tasks or when I'm too knackered.
