---
id: ng4xnh9znp
authors: Lipman et al.
year: 2022
venue: ICLR 2023
read: 2024-11-09
---

# Flow matching

## Idea

直接回归 velocity field 而不是 noise score。不需要用 reverse SDE 来反向去噪，而是学一个 $v_\theta(x_t, t)$ 让轨迹更直接地从初始分布流到目标分布。Conditioning on both start and end points makes the flow "straight" ,  trajectory is deterministic given $t$ and the two endpoints.

The math: 给定 $x_0 \sim p_{\text{data}}$，定义路径 $x_t = (1-t) x_0 + t z$，其中 $z \sim N(0, I)$ 是 noise。Velocity field 是

$$\dot{x}_t = z - x_0$$

Training minimizes $\mathbb{E}[\| v_\theta(x_t, t) - \dot{x}_t \|^2]$ 直接。比 [[DDPM]] 的方法更简洁。

Fewer sampling steps because the paths are straight ,  you're not fighting diffusion backwards, you're flowing along learned paths. This is why it's the basis of [[pi0#数据 and training recipe]]'s action head. The action diffuser in pi0 uses flow matching for faster, cleaner generation.

## 和 DDPM 的区别

[[DDPM]] 学的是 noise prediction ,  给定 $x_t$，predict 加进去的高斯噪声。然后采样时要一步步反向迭代，需要很多 steps（1000 左右）。

Flow matching regresses the velocity directly，sampling 可以用 ODE solver，often converges in 10-50 步。快得多，而且理论上更 elegant。

[[Diffusion vs flow matching]] 里我们想试试能不能用 flow matching 替换 [[Diffusion Policy]] 的 diffusion head。Direct velocity regression 可能对 robot action 更合适？轨迹会更稳定。

## Open questions

My derivation still feels hand-wavy. The connection between minimizing $L_2$ velocity error and actually recovering the true velocity field ,  is that automatic? Do we need any theoretical guarantees about path coverage?

Also, how sensitive is this to initialization? If $x_0$ distribution is weird，does the straight-line assumption break down?

And practically: ODE solver choice matters. RK45 vs Euler？步数 trade-off between quality and speed？Haven't tested this carefully on action data yet.

#paper #research/robot-learning #paper/to-reread
