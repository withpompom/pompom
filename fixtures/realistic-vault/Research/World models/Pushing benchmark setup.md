---
tags:
  - research/world-models
status: active
project: World models
---

## Environment

Running the tabletop pushing benchmark with 2000 episodes total. Fixed 5 object shapes: cube, cylinder, sphere, cuboid, and L-shaped block. All trajectories captured with single 64x64 overhead camera, monochrome, 30fps. Robot is UR5 with parallel gripper. Push distance varies 10-50cm, objects start from random positions within reachable workspace.

Lighting is consistent across episodes but there's unavoidable shadow variation from the gripper itself. Considering whether to standardise gripper position in post-processing or just accept it as part of the learned visual dynamics.

## Splits

| Split | Episodes | Purpose |
|-------|----------|---------|
| Train | 1600 | Model training |
| Validation | 200 | Hyperparameter tuning during training |
| Test (held-out) | 200 | Final evaluation with [[Eval protocol draft]] |

The test split is stratified: 40 episodes per object shape, balanced across push distances. These 200 episodes are locked away - won't touch them until final model is frozen.

Validation split is shuffled across object types to avoid overfitting to particular shapes during training. Using Priya's suggestion to hold out by trajectory rather than by frame, so model doesn't see temporally adjacent frames from held-out sequences.

## Open questions

Should I include gripper-occluded views as separate training data or just let the model learn to handle occlusion naturally? Natural learning is probably more honest, but the benchmark might be harder to pass.

Colour images vs monochrome - depth would be ideal but the overhead camera doesn't give us reliable depth here. Sticking with monochrome for speed, but wondering if I'm throwing away useful information about occlusion boundaries.

Do I need to log actual contact events (force/torque data) for the contact-event accuracy in the eval protocol, or can I infer from motion discontinuities? The gripper has a basic force sensor but it's noisy. Might be worth syncing it with video anyway just in case.
