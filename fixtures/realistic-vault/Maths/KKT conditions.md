---
tags:
  - maths/optimisation
---

## The four conditions

For a constrained optimisation problem with inequality constraints (the standard form), the KKT conditions give necessary conditions for a local minimum. There are four:

**Stationarity:** $\nabla f(x^*) + \sum_i \mu_i \nabla g_i(x^*) = 0$

The gradient of the objective plus a weighted sum of constraint gradients equals zero. See [[Lagrange multipliers]] for the geometric picture.

**Primal feasibility:** $g_i(x^*) \leq 0$ for all $i$

The solution must satisfy all constraints.

**Dual feasibility:** $\mu_i \geq 0$ for all $i$

Multipliers are non-negative. This is the key difference from unconstrained [[Lagrange multipliers]].

**Complementary slackness:** $\mu_i g_i(x^*) = 0$ for all $i$

Either the multiplier is zero, or the constraint is active (tight). I always forget this one. The intuition: if constraint $i$ is not binding, it doesn't "push" the solution, so $\mu_i = 0$. If it is binding, $\mu_i$ can be nonzero.

## Small example

Minimise $f(x) = (x - 3)^2$ subject to $g(x) = x - 2 \leq 0$.

The minimum is at $x^* = 2$ (the constraint binds).

- Stationarity: $2(2 - 3) + \mu \cdot 1 = 0 \Rightarrow \mu = 2$ ✓
- Primal feasibility: $2 - 2 = 0 \leq 0$ ✓
- Dual feasibility: $\mu = 2 \geq 0$ ✓
- Complementary slackness: $\mu \cdot g(x^*) = 2 \cdot 0 = 0$ ✓

## When they are sufficient

> [!tip]
> KKT conditions are sufficient (not just necessary) for a global minimum when the problem is [[Convex optimisation]] ,  specifically when $f$ and all $g_i$ are convex.

In that case, any point satisfying all four KKT conditions is a global optimum. This is why [[Convex optimisation]] is so useful: you can verify you've found the best solution, not just a local one.
