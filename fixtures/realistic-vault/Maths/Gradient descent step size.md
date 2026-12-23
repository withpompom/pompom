---
id: se15pgjgs5
tags:
  - maths/optimisation
---

# Gradient descent step size

For L-smooth functions, step size $\eta = 1/L$ guarantees descent. Check this on the quadratic: $f(x) = \frac{1}{2}x^T A x$ where $L = \lambda_{\max}(A)$.

One step: $x_{t+1} = x_t - \frac{1}{L}\nabla f(x_t) = x_t - \frac{1}{L}Ax_t = (I - \frac{1}{L}A)x_t$

$$f(x_{t+1}) = \frac{1}{2}(I - \frac{1}{L}A)x_t^T A (I - \frac{1}{L}A)x_t$$

The eigenvalues of $(I - \frac{1}{L}A)$ are $1 - \frac{\lambda_i}{L}$, all in $[0, 1)$, so iterates shrink and $f$ decreases. Works.

Related to [[Convex optimisation|convex optimisation]] theory. In practice with neural nets, step size selection is messier - see [[Learning rate warmup]] notes on what actually worked for the dynamics model.
