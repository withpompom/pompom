---
tags:
  - paper
  - research/robot-learning
authors: Kerbl et al.
year: 2023
venue: SIGGRAPH
read: 2025-02-16
---

# 3D Gaussian Splatting

## Summary

Read the Kerbl et al. paper last week. Explicit 3D Gaussians with splatting for real-time novel view synthesis. Much faster than [[NeRF]] - can render at 30+ fps on decent hardware while maintaining decent quality. The idea is simple: initialize Gaussians from SfM point cloud, optimize their positions, covariances, and spherical harmonic coefficients directly with rasterization. No neural network inference required, which changes everything for speed.

#paper

- [x] Download paper and slides
- [ ] Check if their code handles transparent/occluded regions well

## Why faster than NeRF

[[NeRF]] requires shooting rays through an MLP for every pixel, which is slow - minutes per frame even with acceleration structures. The bottleneck is the network queries. Gaussian splatting avoids this entirely by precomputing the scene representation and using standard graphics pipeline tricks (splatting, alpha blending). It's essentially a differentiable rasterizer. Trade-off is that it's less flexible for view interpolation outside the training distribution, but for fixed scenes it's unbeatable.

The explicit nature also means easier to inspect and debug. You can visualize the Gaussians directly, unlike neural network weights.

## Gripper twin idea

Been thinking about reconstructing the test bench with splatting for sim-to-real work. Currently using manual CAD models which is tedious and never quite matches reality - shadows, reflections, wear on the gripper fingers. With a few phone videos from different angles, could generate a photorealistic digital twin in hours instead of days.

Then use it for rendered images in training loop - better visual realism than procedural rendering. Combine with [[Domain randomization]] but keep it grounded in actual bench appearance as the base. Less "randomize everything" and more "we know what real looks like, now add controlled noise".

- [ ] Ask Marta about getting camera rig set up to capture bench from multiple angles
- [ ] Check if there's an existing implementation that handles dynamic objects (gripper moving)
- [ ] Benchmark rendering speed on lab GPU
