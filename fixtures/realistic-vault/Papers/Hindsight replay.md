---
id: 40wbrkw03t
tags:
  - paper
  - research/robot-learning
authors: Andrychowicz et al.
year: 2017
venue: NeurIPS
read: 2024-12-05
---

Hindsight experience replay (Andrianakis et al?) - relabel failed trajectories with the achieved goal as the target, makes sparse reward reaching/pushing tasks learnable. Dense reward from hindsight. Could adapt this for soft gripper tasks, especially where we're learning deformable object manipulation. Worth trying with [[SAC]] for off-policy learning on real robot data.
