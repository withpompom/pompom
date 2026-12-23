---
tags:
  - idea
  - research
---

# Grant idea world model for soft grasp

## Motivation

Most manipulation benchmarks test rigid grasping on objects with stable geometry. But real household tasks - clearing a table, packing a box, handling groceries - involve soft or fragile things: bread, fruit, packaged goods, fabric. Rigid grippers crush them. We have the soft gripper prototype working now, and it can handle these objects without damage, but we still grasp by feel or teleoperation. We need a learned policy that plans grasps given a goal (e.g. "pick up this apple without bruising it").

The hard part is prediction. When a soft finger presses against an object, its shape changes. The deformation depends on finger geometry, pneumatic pressure, object material, and contact location. There is no closed-form model - we need to learn it. A world model that predicts soft finger deformation during contact can be used as a differentiable simulator for grasp planning. This is novel: most work on soft robots uses analytic models or trajectory replay. Learning a world model of soft contact opens the door to generalizing across objects and materials.

The challenge is data. Soft gripper state is high-dimensional: pneumatic pressure, finger pose, deformation (from cameras or tactile sensors). We need a large, clean dataset of soft grasps with synchronized sensor streams. [[Soft gripper data idea]] outlines a logging pipeline. Once we have data, we can train a latent-space world model - probably diffusion-based or VAE-based - and use it for planning via optimization or sampling.

## Proposed approach

Three main threads:

1. **Data pipeline and collection**. Use our soft gripper with our new sensorimotor logging: pressure signals and camera images. [[Soft gripper data idea]] has the detail. We'll collect 500-1000 reach-grasp-lift trajectories on 20-30 object categories (fruit, packaged items, textiles, etc.). Label each with grasp success/failure and object properties.

2. **World model training**. Train a learned world model that predicts future soft finger state given current state and action (pressure command). The state representation will fuse camera images and pressure. We'll experiment with latent vs pixel-space predictions - see [[World model reading list]] for the papers worth reading. Plan to compare VAE, diffusion, and maybe transformer-based models.

3. **Grasp planning via model optimization**. Use the learned model as a differentiable simulator: given an object point cloud and goal (stable grasp), optimize over pressure trajectories to maximize predicted contact stability and object safety. We might also add [[Tactile in the policy input]] to help the planner - tactile feedback during execution could improve robustness.

> [!note]
> The soft gripper prototype is done and working. We have camera rigs set up. The bottleneck right now is the data pipeline - need clean logging and a student to help collect.

## Work packages

WP1: Data infrastructure and baseline collection
- [x] Soft gripper camera rig calibration and setup
- [ ] Pressure and image logging (tight timestamp sync)
- [ ] Collect 500 grasps on 15 objects (3 months, student helper)
- [ ] Label dataset with outcome and object properties

WP2: World model training and comparison
- [ ] Implement VAE-based world model
- [ ] Implement diffusion-based world model
- [ ] Baseline: simple predictors (regression, optical flow)
- [ ] Evaluate on held-out test trajectories
- [ ] Ablation: camera vs pressure vs fused input

WP3: Grasp planning
- [ ] Differentiable simulator interface to trained model
- [ ] Gradient-based planning for reach-grasp trajectories
- [ ] Test on 10 novel objects not in training set
- [ ] Compare to heuristic baselines (MoveIt, pre-defined pressure curves)

WP4: Real-robot validation
- [ ] Closed-loop execution: plan, execute, observe, adapt
- [ ] Safety evaluation (no object damage)
- [ ] Generalization to new materials and sizes
- [ ] Release dataset and model weights

See [[Grant milestones#Late items]] for status on the gripper prototype and real-robot benchmark.

## Budget guess

Two years, roughly GBP 240k-280k depending on how much student help we budget and what equipment we need for tactile sensing.

- Personnel: postdoc (18 months, part-time or full-time depending on hires), PhD student (2 years), part-time student helper for data collection (GBP 12-15k)
- Compute: GPU cluster time or cloud credits (GBP 20-30k for training)
- Equipment: tactile sensor arrays if we go that route (GBP 15-20k), more cameras and mounts (GBP 8k), pneumatic hardware and silicone (ongoing, see [[Soft gripper project budget]])
- Travel and dissemination (conference, workshop visits): GBP 10k
- Contingency: 15%

This assumes we use Priya's current position as co-investigator and Wei's visit as in-kind contribution. Tom's PhD is already funded, so we're not double-charging him, but he will contribute. We should ask Dr Okafor what the overhead rate is before submitting.

## Doubts

**Data quality**. Soft gripper state is noisy. Pressure readings can drift, and camera views of finger deformation are ambiguous at grasp contact (fingers occlude each other). We may need a tactile sensor array (expensive) or to do heavy data filtering/relabeling. If we go tactile, the budget jumps and we need collaborators who know how to integrate pressure sensors into soft fingers without damaging them.

**Generalization**. Training on 15-20 objects is small. Will the learned world model generalize to novel materials? Real fruit has variable ripeness, size, and skin integrity. We might overfit to our specific gripper and lighting. Consider a simulator pre-training step or sim-to-real domain randomization.

**Planning speed**. Differentiable optimization over pressure trajectories could be slow. If grasp planning takes 30 seconds per object, that's not real-time for a reactive system. We might need a learned policy (diffusion or MLP) on top of the world model, which is extra work.

**Collaborators**. We should talk to someone in soft robotics (maybe Oxford, or the group at Cambridge doing pneumatic modelling) and someone in learning-based planning (ETH, CMU). That spreads the risk and adds validation. Dr Okafor has connections; ask him.
