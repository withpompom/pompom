---
id: 96y6k83241
tags:
  - paper
  - research/world-models
authors: Zhang et al.
year: 2023
venue: NeurIPS
read: 2024-04-18
---

# STORM 世界模型

## Overview

STORM (Stochastic Transformer wOrld Model) is trained on raw pixels from Atari 100k, using a transformer-based latent world model with stochastic sampling during rollout. The key idea: learn a compact latent representation and predict future latents autoregressively, sampling from the distribution at each step rather than taking the mode. 看起来是想要在 prediction 中 capture uncertainty, especially for stochastic environments.

架构上分两部分: encoder-decoder 把 pixels 映射到 latent space, 然后用 transformer decoder 自回归预测下一个 latent token. 训练用 next-token prediction loss 加上 reconstruction loss. During model-based control, they sample trajectories from the learned distribution 而不是用 deterministic forward model.

所以和 [[IRIS]] 的核心区别不是 tokens vs continuous, 而是 STORM 显式地 model stochasticity. 这个很重要 because 机器人接触任务里, small changes in gripper position lead to very different contact outcomes - true multimodality, not just noise.

## 和 IRIS 的区别

[[IRIS]] uses VQ-VAE discrete tokens and transformer, very clean approach. 但 IRIS 里 prediction 是 deterministic - given history, output single token sequence. Works on Atari 100k but 我觉得 deterministic prediction 在 contact tasks 会很吃亏.

STORM 通过 sampling 处理这个: $p(s_{t+1} | s_t, a_t) = \int p(z_{t+1} | z_t, a_t) p(s_{t+1} | z_{t+1}) dz_{t+1}$, where $z$ is latent token. During planning, they can either:
- Sample multiple rollouts and ensemble (expensive but better coverage)
- Use distribution statistics directly (faster but loses tail behavior)

Token成本问题和 IRIS 一样存在 - transformer attention 在长 horizon 很贵。但 STORM paper 里他们只用 100k frames 训练, 所以还没碰到 gripper 数据那种需要 longer context 的情况。

[[DreamerV3]] takes different route: continuous latent with symlog 和 free bits, single hyperparameter set across domains. More stable training 但也更复杂。STORM 反而是相对 simple, just stochastic tokens.

## Results on Atari 100k

STORM achieves competitive scores, in the same tier as [[IRIS]] and [[DreamerV3]]. 不过 paper 没有非常 dramatic improvement 相比 deterministic models, 有点 surprising 其实.

| Model | Atari 100k median score | Compute cost | Latent space |
|-------|------------------------|--------------|-------------|
| IRIS | ~1000 | Medium | Discrete tokens |
| STORM | ~1050 | Medium-High | Discrete + stochastic |
| DreamerV3 | ~1100 | High | Continuous |
| DIAMOND | ~1150 | High | Diffusion |
| EfficientZero | ~1300 | Very high | - |

[[DIAMOND]] actually beats STORM on Atari 100k, which makes sense - diffusion model 可能 better at capturing multimodal dynamics 比起 sampling from categorical. [[EfficientZero]] is in different category, uses self-supervised consistency, completely different beast.

论文里没有深入 ablation on stochasticity vs determinism. 只是 show end-to-end scores. 这个对我很重要 - need to know where the gains actually come from for contact tasks.

## 对我项目的意义

Soft gripper data is fundamentally different from Atari. Contact dynamics are:
1. Highly stochastic (object pose, surface friction, deformation)
2. Long-horizon with late consequences (grisp fails 10 frames later)
3. 需要 uncertainty quantification for failure prediction

STORM 的 stochastic sampling 可能能帮助, 但需要 careful evaluation:

- [ ] Test STORM on our gripper video dataset, compare to [[IRIS]] baseline
- [x] Read STORM paper carefully (done, but skimmed ablations)
- [ ] Check if transformer attention 在 ~200 frame rollouts 还 tractable
- [ ] Design metric to measure quality of uncertainty estimates

一个疑虑: STORM paper 用的是 100k Atari frames, which is like 1-2 minutes of video. Our gripper dataset is much longer sequences, and the stochasticity 可能需要更大的 latent space or longer context window.

也要考虑: [[DIAMOND]] 在 Atari 上 beats STORM. Diffusion 可能 fundamentally better for multimodal prediction? 但 diffusion 的 inference cost 很高, for robot control 可能不实用.

## Reproduce 计划

- [x] Pull STORM code (it's on GitHub, jax implementation)
- [ ] Set up on gripper dataset, use same train/val split as IRIS experiments
- [ ] 先 train on 50 hours of demo data, see if it actually learns dynamics
- [ ] Evaluate: video reconstruction, multi-step prediction error, 和 uncertainty calibration
- [ ] Compare planning performance on pick-and-place task vs deterministic model

需要实现:
1. Custom observation encoder for gripper videos (different from Atari obs)
2. Sampling during model-based MPC (currently only have deterministic sampler)
3. Uncertainty-aware loss, maybe downweight high-variance predictions early in training

关键问题: Is the stochasticity from STORM actually learning real contact modes, or just overfitting to observation noise? IRIS 的 deterministic tokens 其实也 implicit model 了 stochasticity through lower capacity - forcing it to average. Need to disentangle.

可能先 try [[DIAMOND]] reproduce 也值得, 因为 outperforms STORM on Atari anyway. 但 diffusion inference 太慢。折中方案: use STORM for offline world model evaluation, use deterministic policy for online control.

Sam 问我 why robot learning 这么难. 我说: "Atari is about what *you* do, gripper is about what the *world* does. Atari is mostly deterministic, gripper is chaos." 他说对哈。
