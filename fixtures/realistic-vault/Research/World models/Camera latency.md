---
id: 942pqjt8pp
tags:
  - research
---

# Camera latency

Wrist camera lags joint state by ~80ms. Need to shift frames in the dataset when training dynamics model - if we don't, the model learns wrong temporal alignment and predictions drift badly. Related to [[Control loop latency]] which compounds the problem on the real arm. Check the frame alignment when we retrain on the gripper experiments.
