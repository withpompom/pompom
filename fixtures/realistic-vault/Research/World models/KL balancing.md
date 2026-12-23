---
tags:
  - research/world-models/latent
status: active
---

## The loss

Using:
$$\mathcal{L} = \mathcal{L}_{\text{recon}} + \beta_{\text{prior}} \cdot \text{KL}(q_t \| p_t) + \beta_{\text{post}} \cdot \text{KL}(q_t \| N(0, I))$$

其中 $q_t$ 是 posterior，$p_t$ 是 prior。试过两种权重方案:

**方案 A (0.8 / 0.2):** $\beta_{\text{prior}} = 0.8$，$\beta_{\text{post}} = 0.2$。把大部分预算给 prior 匹配。

**方案 B (0.2 / 0.8):** 反过来。这样 posterior 受更强的压力回到标准正态。

实际上看 [[KL divergence]] - forward KL (我这里用的) 是 mode-seeking，后验会捏到先验的一个 mode 上。如果 prior 权重太高就很容易全塌。

## 为什么会塌

Posterior 总是先崩：variance 掉到接近零，decoder 就忽视 latent 了。[[Representation collapse]] 就是这个问题的文档。

根本原因：$\text{KL}(q \| p)$ 在 $q$ 有但 $p$ 没有的地方会爆炸 (see [[Why KL is asymmetric|why KL is asymmetric]])。所以 posterior 倾向于缩小自己的支撑集来匹配 prior。我的 prior 初始化太窄或者学得太快，后验就直接跟着坍缩。

换个角度：如果 reconstruction loss 已经很低了，模型根本没有动机去保持 latent 的多样性。它会把信息全挤进 decoder 的权重里。

- [x] 检查 prior 初始化
- [x] 看 KL 项具体的数值变化
- [ ] 试试 [[Dreamer notes|dreamer notes]] 里的 free bits 技巧

## Settings to try

- [x] 降 $\beta_{\text{prior}}$ 到 0.5，见效了一点点但不够
- [ ] Free bits at 1.0 nats: 让 KL 有个下界，不要完全塌
- [ ] KL warmup: 前 50k steps 只用 0.1 倍的 KL loss，慢慢升上去
- [ ] Stop-gradient on prior: `stop_gradient(p_t)` 这样先验不会被后验拉着学坏
- [ ] Increase posterior variance initialization: 让 $q_t$ 一开始就更散，给自己点余地

最可能的修法是 free bits + stop-gradient on prior。有点煞风景但确实有用。下周试。
