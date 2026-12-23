---
id: g9c2zkr6h0
tags:
  - maths
  - maths/optimisation
---

## Quadratic 的情况

考虑最简单的情况: $f(x) = \frac{1}{2}x^T A x$，其中 $A$ 是对称正定矩阵。The Hessian is just $H = A$，so understanding the eigenvalues tells us everything about convergence.

Gradient descent: $x_{t+1} = x_t - \eta \nabla f(x_t) = x_t - \eta A x_t = (I - \eta A) x_t$。

Expanding in the eigenbasis of $A$ (see [[Eigendecomposition reminders]]): if $\lambda_i$ are eigenvalues, then in the direction of eigenvector $v_i$, the component shrinks by factor $(1 - \eta \lambda_i)$ at each step.

For convergence we need $|1 - \eta \lambda_i| < 1$ for all $i$. This gives:
$$0 < \eta < \frac{2}{\lambda_{\max}}$$

所以 largest eigenvalue 决定了稳定的 step size 上限。这就是为什么 [[Hessian 为什么重要]] - it gives us curvature in all directions.

[[Gradient descent step size]] 的规则说对 $L$-smooth 函数，$\eta = 1/L$ 保证下降。这里 $L = \lambda_{\max}$，所以最大的 eigenvalue 就是 smoothness constant。

## Condition number

The ratio $\kappa = \lambda_{\max} / \lambda_{\min}$ tells you how "elongated" the quadratic bowl is. When $\kappa$ is large, 你需要很小的 step size 来避免在大 eigenvalue 方向上发散，but then在小 eigenvalue 方向上收敛就很慢。这就是为什么 ill-conditioned 问题很讨厌。

For 神经网络，计算真正的 Hessian eigenvalues 不可行，但你可以估计最大的几个。Most training algorithms implicitly 处理这个，through learning rate schedules and adaptive methods like Adam.

## 今天的 bug

[[Run 14 diverged|run 14 diverged]] - still annoyed. The KL term exploded at step 40k. I thought maybe the network learned a weird mode in the softmax output, but looking at the logs, the controller loss was fine until then.

> [!warning]
> Suspect: lr warmup 可能被跳过了。After Marta restarted the cluster Thursday, the config might not have reloaded properly. Need to check the actual learning rate schedule that was used.

会和 Marta 明天确认。In the meantime: maybe the gripper network's Hessian became very ill-conditioned mid-training，特别是在 KL term 开始 dominate 的时候。Should log some eigenvalue estimates (at least the largest few) of the policy network's Hessian periodically. Might give us warning signs.
