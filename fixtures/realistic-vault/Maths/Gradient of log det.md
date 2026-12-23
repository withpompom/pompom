---
id: 6n568erp11
tags:
  - maths/linear-algebra
---

# Gradient of log det

$\frac{d}{dX} \log \det X = X^{-T}$

This is why log det keeps showing up when you take gradients of Gaussian entropy or KL divergence - the inverse transpose pops out everywhere. Useful for optimization in learned covariance matrices.
