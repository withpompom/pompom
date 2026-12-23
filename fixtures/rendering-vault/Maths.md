---
id: rv07mt
tags: [research]
---

# Maths

The discount factor $\gamma \in [0, 1)$ keeps the sum finite, and the value of a state is $V^\pi(s) = \mathbb{E}_\pi[G_t \mid S_t = s]$. A price is not maths: the pads cost $12 and the screws $3.

The Bellman equation, on its own line:

$$
V^\pi(s) = \sum_{a} \pi(a \mid s) \sum_{s', r} p(s', r \mid s, a)\left[r + \gamma V^\pi(s')\right]
$$

A long equation that will not fit a narrow window:

$$
\mathcal{L}(\theta) = \mathbb{E}_{(s_t, a_t, r_t, s_{t+1}) \sim \mathcal{D}}\left[\left\| \hat{s}_{t+1}(s_t, a_t; \theta) - s_{t+1} \right\|_2^2 + \lambda_r \left( \hat{r}_t(s_t, a_t; \theta) - r_t \right)^2 + \lambda_{\mathrm{KL}}\, D_{\mathrm{KL}}\!\left( q_\theta(z_t \mid s_t) \,\|\, p(z_t) \right) \right] + \beta \sum_{k=1}^{K} \left\| \theta_k \right\|_2^2
$$

Aligned steps:

$$
\begin{aligned}
G_t &= r_{t+1} + \gamma r_{t+2} + \gamma^2 r_{t+3} + \cdots \\
    &= r_{t+1} + \gamma \left( r_{t+2} + \gamma r_{t+3} + \cdots \right) \\
    &= r_{t+1} + \gamma G_{t+1}
\end{aligned}
$$

Inline maths in a list:

- The error after $n$ steps grows like $(1 + \epsilon)^n - 1 \approx n\epsilon$ for small $\epsilon$.
- A fraction inline, $\frac{\partial \mathcal{L}}{\partial \theta}$, makes the line taller.

Maths that does not parse: $\frac{1}{$ and $$\begin{matrix} a & b$$
