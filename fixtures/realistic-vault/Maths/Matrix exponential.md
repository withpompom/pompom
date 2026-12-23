---
id: 5h904jpryg
tags:
  - maths/linear-algebra
---

## Definition

The matrix exponential is defined by the series:

$$\exp(A) = I + A + \frac{A^2}{2!} + \frac{A^3}{3!} + \cdots = \sum_{n=0}^{\infty} \frac{A^n}{n!}$$

This converges for all square matrices $A$. It's the natural extension of the scalar exponential to matrices. Basic properties: $\exp(A + B) = \exp(A)\exp(B)$ only if $A$ and $B$ commute; $\frac{d}{dt}\exp(tA) = A\exp(tA)$; and $\det(\exp(A)) = \exp(\text{tr}(A))$. #maths/linear-algebra

## Skew-symmetric case

When $A$ is skew-symmetric (i.e., $A^T = -A$), the exponential $\exp(A)$ is always a rotation matrix. This is because skew-symmetric matrices generate SO(3), the group of rotations. The connection is deep: [[Lie groups for rotations]] explains how the Lie algebra so(3) of skew-symmetric 3×3 matrices maps to the group SO(3) via the exponential map.

For a skew-symmetric matrix $K$ with $K^2 = -v \otimes v$ (where $v$ is a unit vector and $\otimes$ denotes outer product), the closed form is given by [[Rodrigues formula]]: $R = I + \sin(\theta) K + (1 - \cos(\theta)) K^2$. This is easier to compute than the full series, especially if $\theta$ is small.

## Link to ODEs

The matrix exponential solves the linear ODE $\dot{x} = Ax$ with initial condition $x(0) = x_0$:

$$x(t) = \exp(tA) x_0$$

When $A$ is skew-symmetric, this gives rotational flow. For example, integrating a rigid body's angular velocity $\omega$ over small time steps uses $\exp([\omega]_{\times} \Delta t)$ to update the rotation matrix, where $[\omega]_{\times}$ is the skew-symmetric form of $\omega$. This is why the matrix exponential is essential in robotics: robot manipulators rotate, and their kinematics are governed by these ODEs.

The series definition is impractical for numerical computation; instead use matrix logarithm to decompose rotations or integrate via Cayley transform or other approximations.
