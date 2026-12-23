---
tags:
  - research/robot-learning
---

Wrist camera gives better control on final approach but drifts; fixed side camera more reliable overall. Keep both for [[Teleop data collection setup]]. Need to log exact poses of each camera - calibrate before each session and save to metadata. Check [[Wrist vs overhead camera]] for model performance trade-offs; the compute cost might matter for real-time inference on the gripper hardware.
