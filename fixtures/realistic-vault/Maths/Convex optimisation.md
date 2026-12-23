---
id: 2vy64qv3jx
tags:
  - maths
  - maths/optimisation
---

# Convex optimisation

## Convex sets and functions

A set $C$ is convex if for any two points $x, y \in C$ and $\theta \in [0, 1]$, the point $\theta x + (1 - \theta) y$ also lies in $C$. Geometrically: the line segment between any two points stays inside. Halfspaces, balls, and polyhedra are convex. Unions are not (usually).

A function $f$ is convex if its epigraph (the set of points lying on or above the graph) is a convex set. Equivalently,

$$f(\theta x + (1 - \theta) y) \le \theta f(x) + (1 - \theta) f(y)$$

for all $x, y$ in the domain and $\theta \in [0, 1]$. Strictly convex means strict inequality.

The key classes: quadratic forms $\mathbf{x}^T Q \mathbf{x}$ (when $Q$ is positive semidefinite), norms, negative entropy, indicator functions of convex sets. See [[凸集与凸函数]] for a longer list and the second-order condition in terms of the Hessian.

> [!note]
> If the objective is convex and the constraints define a convex set, any local minimum is global. This is why convex problems are tractable: no hidden valleys.

For soft gripper design, the collision-free region is convex when we can write it as $\mathbf{A} \mathbf{x} \le \mathbf{b}$ (a polyhedron). That's rare for non-trivial shapes, but piecewise convex approximations are useful.

## First-order condition

If $f$ is convex and differentiable, then $x^*$ is a global minimum if and only if

$$\nabla f(x^*) = 0$$

or more generally, if $x^* \in C$ (a convex set),

$$\nabla f(x^*)^T (y - x^*) \ge 0 \quad \text{for all } y \in C$$

This first-order condition is both necessary and sufficient for convex problems. No need to compute the Hessian or worry about saddle points.

When we have inequality constraints $g_i(\mathbf{x}) \le 0$ and equality constraints $h_j(\mathbf{x}) = 0$, the picture becomes [[Lagrange multipliers]]. For inequality constraints especially, the KKT conditions formalise when a point is optimal. See [[KKT conditions]] for the full list; the tricky bit is complementary slackness, which says an inactive constraint has zero multiplier.

In the lab, I use this to check: if I compute a solution and can verify the first-order condition holds, I know it is optimal without running a solver to convergence. For the soft gripper force distribution, this is the difference between guessing and knowing.

## Duality in one page

The primal problem is

$$\min_{\mathbf{x}} f(\mathbf{x}) \quad \text{subject to} \quad g_i(\mathbf{x}) \le 0, \quad h_j(\mathbf{x}) = 0$$

The Lagrangian is

$$L(\mathbf{x}, \lambda, \nu) = f(\mathbf{x}) + \sum_i \lambda_i g_i(\mathbf{x}) + \sum_j \nu_j h_j(\mathbf{x})$$

with $\lambda_i \ge 0$. The dual function is

$$g(\lambda, \nu) = \min_{\mathbf{x}} L(\mathbf{x}, \lambda, \nu)$$

and the dual problem is to maximise $g(\lambda, \nu)$ over $\lambda \ge 0$ and $\nu$ (unrestricted).

> Weak duality always holds: $g(\lambda, \nu) \le p^*$, where $p^*$ is the optimal primal value. Strong duality (equality) holds for convex problems satisfying mild constraint qualifications (Slater's condition: there exists a strictly feasible point).

Why does this matter? The dual often has a cleaner form or reveals hidden structure. For grasp planning, the dual of the force-balance problem can expose which contact points are "active" (carrying load) at optimality. Also, if you can find dual feasible $(\lambda, \nu)$ and primal feasible $\mathbf{x}$ such that $f(\mathbf{x}) = g(\lambda, \nu)$, you have proved optimality of both without solving either to high precision.

## Where this helps the gripper work

In soft gripper simulation and grasp synthesis:

1. **Contact point selection.** Choosing which fingers to use and where to press is a discrete problem, but relaxing it to a convex problem (e.g., minimising force magnitude subject to force balance and friction cone constraints) gives a lower bound and often a good heuristic.

2. **Grasp quality.** Metrics like the largest perturbation force the gripper can withstand often reduce to a convex optimisation problem. We solve them offline and build lookup tables.

3. **World model training.** The loss function (MSE or cross-entropy) is convex in the parameters if the model is linear; for neural networks it is not, but understanding convex analysis helps us recognise where SGD might struggle and where a better initialisation or regulariser helps.

4. **Step size in learning.** When training the model, [[Gradient descent step size]] gives a rough bound. For a smooth quadratic toy problem, $\alpha = 1/L$ guarantees descent. I should verify this on a simple test case; Tom keeps asking why we use a fixed schedule instead of line search, and the answer involves smoothness and computational cost.

5. **Intuition from play.** [[Go 和 grasp planning#棋感和 grasp]] connects the pattern recognition in Go (reading local shapes and tempo) to choosing grasps: both involve search depth versus intuition, and knowing when a local move (a single contact point) serves a larger goal. The world model plays the same role as a Go player's shape sense, it lets you prune bad moves early.

Convexity is a luxury we do not always have, but when we find it, we use it.
