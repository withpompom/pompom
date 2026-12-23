---
id: wm01ab
aliases: [World model, 世界模型]
tags: [research/world-models]
created: 2026-08-14
---

# World models

A world model is a learned simulator: given the current state and an action, it predicts what happens next. An agent can then plan by imagining futures instead of trying them for real.

## Definition

A model $p(s_{t+1} \mid s_t, a_t)$ trained from experience, often in a compressed latent space. ^def

## Why they matter

- Planning without touching the real robot, which is slow and breaks things.
- Data efficiency: one hour of real experience can be replayed as many hours of imagined rollouts.
- They connect to [[Sim-to-real transfer]], because a good world model is a simulator you did not have to write by hand.

### Open problems

Compounding error over long horizons is the main one. Small mistakes in each predicted step add up until the imagined future has nothing to do with the real one. See [[Diffusion policies]] for one way people sidestep it, and [[模型预测控制|MPC]] for the classical answer of replanning every step.

## Related

[[Reinforcement learning]] · [[Transformer]] · [[世界模型综述]]
