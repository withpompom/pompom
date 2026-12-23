---
id: s2bx8gpy1z
tags:
  - research/world-models
---

Pushing task - action repeat experiments:
- repeat=2: smoother rollouts, better trajectories
- repeat=1: too jittery, model struggles with contact dynamics
- repeat=4: loses fine-grained timing on grasp contact, overshoots

stick with repeat=2 for now. might revisit if we care more about speed later.
