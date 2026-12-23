---
id: a3d2p2rqn0
tags:
  - research/robot-learning
---

Tried EMA weights on the diffusion policy instead of raw weights for inference - much smoother action trajectories, less jittery. Makes sense given [[Diffusion policy basics]] relies on iterative denoising; EMA stabilises this. Using decay=0.999 for now, might tune down slightly if we need faster response. Check Tom's logs on the gripper tests.
