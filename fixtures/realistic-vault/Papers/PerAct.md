---
authors: Shridhar et al.
year: 2022
venue: CoRL 2022
read: 2024-11-20
---

## Idea

Shardlow et al. voxelise the scene into a 3D grid, encode it with a ViT backbone, then use a transformer decoder to output 6-DoF action sequences from language. The voxel representation is meant to be permutation-invariant and scale-friendly compared to point clouds. Language goals are embedded and fused into the scene representation.

Closely related to [[CLIPort]] in spirit (language + spatial reasoning) but working in 3D volumetric space rather than top-down image space, so more relevant to our gripper work. The action chunking idea echoes [[ACT and ALOHA]], though PerAct doesn't explicitly use a rig. They train on RLBench with few-shot learning - 18 tasks, each from just 10-20 demos. Solid results across manipulation primitives.

#paper #research/robot-learning

## Results

18 RLBench tasks, reasonable success rates (varies 40-80% depending on task complexity). Few-shot generalisation is the headline claim - you don't need thousands of episodes like [[RT-1]]. The voxel representation is interpretable: you can visualise which parts of the scene the model attends to.

End-to-end learning avoids hand-crafted reward functions. Works for both seen and unseen object instances within a task.

## Doubts

The voxel grid scales poorly. Memory and compute blow up with resolution and scene size - they used 100³ resolution, which is already pushing it. What happens when you want finer detail or a larger workspace? The paper doesn't address this. Also, everything is still simulation (RLBench). Sim-to-real gap is huge and they don't tackle it.

Language grounding feels somewhat superficial - the embedding is just concatenated into the latent. No deep semantic reasoning about what the instruction means for affordances. And 10-20 demos per task is still quite a few.

Worth reading for the voxel idea, but I'm sceptical about real deployment. The computational cost when we're thinking about embedded systems for our soft gripper is a real problem.
