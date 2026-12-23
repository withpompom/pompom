---
id: rgq61aee4f
tags:
  - maths/optimisation
---

# Lagrange multipliers

## Geometric picture

At the constrained optimum, the gradient of the objective function is parallel to the gradient of the constraint. This is the key insight: $\nabla f = \lambda \nabla g$ where $g$ is the constraint.

Intuitively, if they weren't parallel, you could move along the constraint surface in a direction with a component perpendicular to $\nabla f$, which would increase (or decrease) $f$ further. At the optimum, there's nowhere left to go, the only directions along the constraint are perpendicular to $\nabla f$.

## Worked example

Minimise $f(x, y) = x^2 + y^2$ subject to $g(x, y) = x + y - 2 = 0$.

Set up the Lagrangian:
$$\mathcal{L} = x^2 + y^2 - \lambda(x + y - 2)$$

Take derivatives and set to zero:
$$\frac{\partial \mathcal{L}}{\partial x} = 2x - \lambda = 0 \implies x = \frac{\lambda}{2}$$
$$\frac{\partial \mathcal{L}}{\partial y} = 2y - \lambda = 0 \implies y = \frac{\lambda}{2}$$
$$\frac{\partial \mathcal{L}}{\partial \lambda} = -(x + y - 2) = 0$$

From the first two, $x = y$. Substituting into the constraint: $2x = 2$, so $x = y = 1$ and $\lambda = 2$. The minimum value is 2.

## Meaning of lambda

$\lambda$ tells you how much the optimum value would improve if you relaxed the constraint slightly. It's the marginal cost of the constraint. If $\lambda > 0$, the constraint is active, binding and harmful. If you could slightly increase the RHS of the constraint (loosen it), the objective would decrease by approximately $\lambda$ times the relaxation.

For inequality constraints like $g(x, y) \leq 0$, we need [[KKT conditions]] to handle whether the constraint is active. This becomes essential in [[Convex optimisation]] where we need complementary slackness: either $\lambda = 0$ (constraint inactive) or $g = 0$ (constraint active).

In practice, the sign and magnitude of $\lambda$ guide sensitivity analysis and help you understand which constraints matter for the solution.
