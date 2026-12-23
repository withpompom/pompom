---
tags:
  - maths/optimisation
---

# Hessian 为什么重要

Second derivative matrix tells you curvature of the loss landscape. If [[Positive definite matrices]], local minimum. If negative definite, local maximum. Mixed eigenvalues = saddle point.

Newton's method uses $H^{-1}$ to update: $\theta_{t+1} = \theta_t - H^{-1} \nabla f$. Theoretically beautiful but computing and storing the Hessian is $O(n^2)$ memory and $O(n^3)$ for inversion. Completely impractical for deep networks with millions of parameters.

$$H = \begin{bmatrix} \frac{\partial^2 f}{\partial \theta_1^2} & \frac{\partial^2 f}{\partial \theta_1 \partial \theta_2} \\ \frac{\partial^2 f}{\partial \theta_2 \partial \theta_1} & \frac{\partial^2 f}{\partial \theta_2^2} \end{bmatrix}$$

用 first-order methods (SGD, Adam) 反而更实用。但理解 Hessian structure 对调试优化很有用。eigenvalue spectrum 告诉你 loss surface 有多"狭窄"。
