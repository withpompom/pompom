---
id: 4e88k39frk
tags:
  - paper
  - research/world-models
authors: van den Oord et al.
year: 2017
venue: NeurIPS
read: 2024-10-19
---

# VQ-VAE

## Idea

核心思路很简单：用 vector quantisation 把连续的 latent space 离散化。encoder 产生一个 continuous embedding，然后每个向量被 quantise 到最近的 codebook entry。问题是 gradient 不能通过 quantisation 操作，所以用 straight-through estimator：forward pass 中正常 quantise，backward pass 中假装 quantisation 没发生，梯度直接通过。

本质上是在用离散的 tokens 替代连续的 latent codes。对比 [[VAE]] 中的连续表示，VQ-VAE 不需要 KL divergence 来让 posterior 接近先验 - codebook 本身约束了 representation 空间。Codebook 的每个 entry 就是一个 learned prototype。

$$L = ||x - \hat{x}||^2 + ||sg[e(x)] - q||^2 + \beta ||e(x) - sg[q]||^2$$

第二项让 codebook 更新，第三项让 encoder 稳定。$sg[\cdot]$ 是 stop gradient。

## Codebook collapse 问题

有些 codebook entries 永远被用不到（dead codes），或者所有样本都 quantise 到一两个 entries。模型学不到有意义的离散表示，就变成了废物。

exponential moving average 的更新有帮助但不是银弹。也可以用 entropy 正则化或者 perplexity 监测。一旦 collapse 了就很难恢复。需要小心初始化和 learning rate 调参。

## Why it matters for world models

Discrete tokens 对 world models 特别有用。[[IRIS]] 用 VQ-VAE 把 observations 压成 tokens，然后 transformer 预测 token 序列 - 这样可以处理很长的 horizon，token cost 低。[[Genie]] 也是类似思路，虽然它做的不是 physics prediction。

如果用连续 latent space，decoder 要重建的是连续高维向量，loss landscape 複雑。离散 tokens 让 sequence modeling 部分变成标准的 language modeling 问题。而且可以共用 discrete representation，不同的 model head（prediction, control 等）都用同一套 tokens。

缺点是 quantisation 本身有信息损失。对细粒度的 dynamics 可能有影响 - motion blur 或者 细微的物理互动可能被 token 压掉。但对于大多数 downstream tasks 够用。
