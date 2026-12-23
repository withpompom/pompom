---
id: kqt1nk0n80
tags:
  - maths
  - maths/linear-algebra
---

## Representations compared

For the manipulation pipeline I need to pick a rotation representation that doesn't gimbal lock, computes efficiently, and is practical to store. The usual suspects:

**Rotation matrices** ($SO(3)$, 9 parameters): Orthogonal $R \in \mathbb{R}^{3 \times 3}$ with $R^T R = I$ and $\det(R) = 1$. Direct for composing rotations and transforming vectors. But redundant - only 3 true DOF. Constrained optimization is awkward. See [[旋转矩阵 vs 欧拉角]] for why this beats Euler angles.

**Axis-angle** (4 parameters): rotation of angle $\theta$ around unit axis $\hat{u}$. Compact and intuitive. Singularity at $\theta = 0$ makes derivatives messy. Also $(\hat{u}, \theta)$ and $(-\hat{u}, 2\pi - \theta)$ are the same rotation.

**Unit quaternions** ($\mathbb{H}$, 4 parameters): $q = w + x\mathbf{i} + y\mathbf{j} + z\mathbf{k}$ with $\|q\| = 1$. Smooth, no singularities. Slerp interpolation is elegant. Composition is fast: $q_1 q_2$ is just 16 multiplies. But not immediately geometric - takes a moment to parse.

| Representation | DOF | Singularities | Compose | Compute |
|---|---|---|---|---|
| Rotation matrix | 3 (9 stored) | None | $R_1 R_2$ | Direct |
| Axis-angle | 3 (4 stored) | $\theta=0$ | Rodrigues | Fiddly |
| Quaternion | 3 (4 stored) | None | $q_1 q_2$ | Via matrix |

## Double cover

Here's the catch: $q$ and $-q$ represent the same rotation. This is the double cover - $\mathbb{H}$ to $SO(3)$ is 2-to-1. In practice, it's fine: just keep $w \geq 0$ or handle sign flips when comparing. The upside is that [[Lie groups for rotations]] becomes cleaner in the quaternion double cover; the exponential map doesn't have the wraparound of $SO(3)$ directly.

> [!warning]
> Quaternion interpolation (slerp) can take the long path around if you don't check the dot product's sign first. Always `if q1 · q2 < 0: q2 := -q2` before slerping.

## What I will use

Store rotations as quaternions. Low memory, no constraints to enforce. For forward kinematics and jacobian computations, convert to matrices - that's where I need geometric clarity and vectorization. For the diffusion policy backbone, [[Action space choice]] will decide whether to output end-effector pose (stored as quat + position) or velocity, but either way, quaternions in the observation space, matrices for the math.

Tom mentioned doing axis-angle in some papers. I'll compare later, but starting with quats.
