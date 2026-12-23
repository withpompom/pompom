---
tags:
  - maths
  - maths/linear-algebra
---

## Shape conventions

The Jacobian $J$ of $f: \mathbb{R}^n \to \mathbb{R}^m$ is $m \times n$. Each row is the gradient of one output. I keep forgetting this and have to draw it out. If I want the tangent vector to propagate forward through the map, I multiply $J \cdot v$ where $v \in \mathbb{R}^n$. If I want to backprop, I multiply $\lambda^T \cdot J$ where $\lambda \in \mathbb{R}^m$ is the upstream gradient. This is what [[Chain rule in backprop]] is doing.

In PyTorch and TensorFlow, when you ask for the Jacobian of a batched function you get shape $(\text{batch}, m, n)$. Never forget the batch dimension at the front.

| Operation | Left multiply? | Right multiply? |
|-----------|---|---|
| Forward tangent | No | Yes: $J \cdot v$ |
| Backward gradient | Yes: $\lambda^T \cdot J$ | No |
| Stack Jacobians | Prepend batch dim | Stack as rows |

## Change of variables

The key: $\det(J)$ tells you how volume scales. If you integrate $f(x)$ over region $D$ and change variables to $y = g(x)$, then

$$\int_D f(x) \, dx = \int_{g(D)} f(g^{-1}(y)) \left| \det J_g(y) \right| dy$$

The determinant accounts for how the coordinate system stretches. It's the same factor as in [[雅可比矩阵直觉]].

## Jacobian of a robot arm

For a 7-DOF manipulator, forward kinematics is $T = f(q)$ where $q \in \mathbb{R}^7$ and $T$ is the end-effector pose. The geometric Jacobian maps joint velocities to end-effector twist:

$$v_{\text{ee}} = J(q) \dot{q}$$

$J$ is $6 \times 7$ (6D spatial velocity, 7 joints). Singularities occur where $\text{rank}(J) < 6$. The columns tell you the instantaneous contribution of each joint to the end-effector motion. When I'm debugging gripper control, I often check the condition number of $J$.

## Common mistakes

- Confusing $(m, n)$ vs $(n, m)$ and then multiplying vectors on the wrong side.
- Forgetting the absolute value in change of variables when the map reverses orientation.
- Using Jacobians for nonlinearities that are actually quite strong. The [[Extended Kalman filter linearisation]] breaks badly if your dynamics curve a lot. Seen this kill filters in sim and on hardware.
- Computing the full matrix when you only need $J \cdot v$ (wasteful memory, slow). Autograd handles this if you structure the code right.
