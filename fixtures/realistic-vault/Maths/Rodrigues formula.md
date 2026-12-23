---
id: m5pcn44h6h
---

Axis-angle to rotation matrix: $R = I + \sin(\theta) K + (1 - \cos(\theta)) K^2$ where $K$ is the skew-symmetric cross-product matrix of the unit axis. The $K^2$ term is key - don't mess it up.

This is the closed form of [[Matrix exponential]] for rotation: $R = \exp(\theta K)$ expanded out.

#maths/linear-algebra

$$K = \begin{bmatrix} 0 & -k_z & k_y \\ k_z & 0 & -k_x \\ -k_y & k_x & 0 \end{bmatrix}$$

Useful for derivatives and numerical stability. Remember: second-order in $\theta$, not first.
