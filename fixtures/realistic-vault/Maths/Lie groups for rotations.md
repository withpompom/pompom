---
id: hm5spgs23k
tags:
  - maths
  - maths/linear-algebra
---

# Lie groups for rotations

## Why bother

Can't keep waffling on this. Need to actually understand SO(3) properly because I keep hand-waving when explaining the gripper's pose estimator to Priya, and it's embarrassing. Also, the literature just assumes you know this stuff. Every paper writes "the tangent space at the identity" and moves on. Fine for people who did pure maths, but I learned robotics and now I'm patching holes.

The practical bit: we represent robot poses as rotation matrices, but we optimize over perturbations that live in a different space (the Lie algebra). Until I properly understand why, I can't reason about what's happening in the code or debug issues confidently.

## SO(3) as a group

SO(3) is the group of all 3x3 proper rotation matrices. "Proper" means determinant 1 (no reflections). It's a group because you can multiply rotations and get another rotation, there's an identity, and every rotation is invertible.

The key insight: SO(3) is also a manifold. It's not a flat vector space (you can't just add two rotation matrices and get another rotation). It's a curved 3-dimensional surface sitting inside the 9-dimensional space of all 3x3 matrices. That curvature matters.

Topologically, SO(3) is a bit weird. It's not simply connected - if you have a closed loop of rotations, you can't always shrink it to a point. This is related to why [[SO(3) vs quaternions]] shows that quaternions double-cover SO(3): two unit quaternions represent the same rotation.

## The Lie algebra so(3)

The Lie algebra so(3) is the tangent space to SO(3) at the identity. Every element is a 3x3 skew-symmetric matrix:

$$K = \begin{pmatrix} 0 & -\omega_3 & \omega_2 \\ \omega_3 & 0 & -\omega_1 \\ -\omega_2 & \omega_1 & 0 \end{pmatrix}$$

This is compact notation for a vector $\omega = (\omega_1, \omega_2, \omega_3)$ - the axis of rotation scaled by angle. The hat operator converts vectors to skew-symmetric matrices: $[\omega]_\times$.

Why skew-symmetric? Because at the identity, the tangent space to SO(3) consists of infinitesimal rotations. If you have a curve $R(t)$ of rotations with $R(0) = I$, then $\frac{dR}{dt}|_{t=0} K$ is always skew-symmetric. It's forced by the constraint that $R^T R = I$ always.

## Exp and log maps

The bridge between the Lie algebra (tangent space) and the group is the exponential map:

$$\exp: \mathfrak{so}(3) \to SO(3), \quad R = \exp(K) = \sum_{n=0}^{\infty} \frac{K^n}{n!}$$

This is the [[Matrix exponential]] - series definition, but there's a closed form via [[Rodrigues formula]]. For a skew-symmetric matrix $K$ corresponding to axis-angle $(\theta \mathbf{u})$:

$$R = I + \sin(\theta) K + (1 - \cos(\theta)) K^2$$

where $K^2$ captures the rotation. Memorise that $K^2$ term - it's the key to the formula.

The inverse is the logarithm: $K = \log(R)$. Given a rotation matrix, extract the angle from the trace and the axis from the skew part. It's well-defined except at the identity (where there's a singularity).

- [x] Verify that $\exp(K)$ really does give a proper rotation (determinant 1, orthogonal)
- [ ] Actually implement log in the pose estimator - currently using atan2 hacks

## Perturbations and the pose estimator

This is the part that finally clicked. In our pipeline:

1. We estimate a rotation $R$ from sensor data
2. We want to optimize it by adding small perturbations
3. But you can't just do $R + \delta R$ - that breaks orthogonality
4. Instead, you perturb in the Lie algebra: $R' = \exp(\delta K) R$ or $R' = R \exp(\delta K)$

The perturbations $\delta K$ live in so(3), which is 3-dimensional and acts like $\mathbb{R}^3$ locally. That's why we can optimize over 3 parameters.

When the perturbation is small, $\exp(\delta K) \approx I + \delta K$, so you're moving along the manifold in a direction tangent to SO(3) at your current point. This is much cleaner than trying to work with 9 constrained variables.

Related: [[Adjoint representation confusion]] - when you change which frame the perturbation is expressed in, there's an adjoint map $\text{Ad}_g$ that moves the tangent vector. Still half don't get it, but knowing it exists helps.

```python
# Pseudocode for perturbation-based optimization
delta_omega = optimizer.step()  # 3-dimensional vector
delta_K = skew_symmetric(delta_omega)
R_perturbed = np.exp(delta_K) @ R_current
```

## Still confusing

- Why exactly is the double cover of SO(3) by SU(2) (via quaternions) important? I know it matters for interpolation and avoiding gimbal lock, see [[SO(3) vs quaternions]], but the deep reason eludes me.
- The Adjoint map and how it transforms tangent vectors between frames - I can follow the algebra but not the geometry.
- Local vs global structure. I understand small perturbations, but how does the full topology affect algorithms?
- There's probably an elegant way to think about the Baker-Campbell-Hausdorff formula that I'm missing.

Need to sit down with a cup of gongfu tea and either find a cleaner reference or work through do Carmo or Hall properly.
