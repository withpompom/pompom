---
id: 45px1gaj9k
tags:
  - paper
  - research/robot-learning
authors: Zeng et al.
year: 2020
venue: CoRL
read: 2023-09-18
---

# Transporter Networks

## Idea

Pick-and-place via learned feature maps. The core insight: represent the scene as a spatial feature map, then use cross-correlation to find where to pick (query against learned pick features) and where to place (query against learned place features). It's essentially template matching in learned space. The network learns what pixels matter, and displacement becomes a learned spatial operation rather than regression in pixel coordinates.

Very clean formulation. The pick and place locations fall straight out of argmax over the correlation heatmap. No explicit coordinate regression, no predicting rotations as Euler angles, just spatial indexing.

## Why so data efficient

Equivariance is the answer. SE(2) equivariance (translation + rotation) comes almost for free from the spatial structure. If you rotate the gripper frame, the feature maps rotate the same way, so the correlation peaks in the right places. You don't need to show the network 100 variations of "pick the red block", it generalises across poses and positions because the spatial layout is intrinsic to the representation.

This is why so few demos suffice. A handful of trajectories cover the manifold of solutions in a way that, say, end-to-end pixel-to-action regression never would.

Related approaches like [[CLIPort]] and [[PerAct]] take different angles, CLIP semantics versus voxel grids and language, but Transporter Networks nail something fundamental about spatial reasoning that makes them hard to beat on tabletop tasks.

## Limits

Assumes relatively clean, top-down visibility. If occlusion is heavy or the scene is cluttered in 3D, the 2D heatmaps become ambiguous. Also assumes pick and place are separable operations; it struggles with tasks where the two are tightly coupled or require dextrous manipulation.

The soft gripper work we're doing needs 6-DoF reasoning and in-hand manipulation. Transporter Networks alone won't scale there, we'd need 3D feature volumes or some other volumetric representation. But the equivariance principle is worth keeping in mind.
