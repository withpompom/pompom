---
id: 1sc21c3wsf
tags:
  - maths
  - maths/probability
---

## Linearise around the mean

The [[Kalman filter]] works perfectly when $f$ and $h$ are linear. In nonlinear systems, the Extended Kalman Filter (EKF) makes a local linear approximation: replace the nonlinear dynamics $\mathbf{x}_{k+1} = f(\mathbf{x}_k, \mathbf{u}_k)$ and observation model $\mathbf{z}_k = h(\mathbf{x}_k)$ with their [[Jacobians]] evaluated at the current state estimate $\hat{\mathbf{x}}_k$.

So the predict step uses

$$\hat{\mathbf{x}}_{k+1}^- = f(\hat{\mathbf{x}}_k, \mathbf{u}_k)$$
$$\mathbf{P}_{k+1}^- = \mathbf{F}_k \mathbf{P}_k \mathbf{F}_k^T + \mathbf{Q}_k$$

where $\mathbf{F}_k = \frac{\partial f}{\partial \mathbf{x}}\big|_{\hat{\mathbf{x}}_k}$ is the state Jacobian. Similarly in the update step, $\mathbf{H}_k = \frac{\partial h}{\partial \mathbf{x}}\big|_{\hat{\mathbf{x}}_k}$ replaces the observation model. This is first-order Taylor expansion: we're saying the function behaves linearly in a neighbourhood of where we are right now.

> [!warning]
> The Jacobians change at each timestep. You have to recompute them.

## Where it fails

When the nonlinearity is strong, the local linear approximation is poor. The filter's estimate drifts because the prediction covariance $\mathbf{P}$ gets out of sync with the true error. The gain becomes miscalibrated.

A classic failure case: a robot sees a landmark 100 m away. A 5-degree error in bearing becomes a 9 m lateral error at the landmark. The Jacobian near the current (bad) estimate doesn't capture how fast the nonlinearity grows further out.

## Orientation states

Orientation is particularly bad. If you parameterise rotation as Euler angles or a 3D vector, you hit gimbal lock or the linearisation breaks entirely near singularities. Worse: rotations live on a *manifold*, not Euclidean space. A small error in yaw and a small error in roll are not independent perturbations in $\mathbb{R}^3$; they're curves on SO(3).

The right fix: use [[Lie groups for rotations]]. Represent the state estimate on the manifold itself, and let perturbations live in the Lie algebra $\mathfrak{so}(3)$ of infinitesimal rotations. The filter then operates in the tangent space where linearisation makes actual sense. Many modern systems (visual-inertial odometry, drones) use this: the EKF-on-manifold or "invariant EKF".

I should implement this for the gripper tracking task. Currently using angle-axis but the linearisation is sketchy.
