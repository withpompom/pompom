---
id: zhnjqf84rc
tags:
  - paper
  - research/world-models
authors: Hansen et al.
year: 2022
venue: ICML
read: 2025-01-12
---

## Summary

Read Schaal et al.'s TD-MPC paper last week. Core idea: learn a latent world model for planning without reconstructing observations. Use temporal-difference learning to train the model, then plan in latent space with MPPI. The model is task-oriented - trained to predict returns and values, not pixel reconstruction. This is a meaningful departure from the Dreamer family. #paper

## No decoder

The key insight is you don't need a decoder. [[DreamerV3]] and [[PlaNet]] both learn latent representations via reconstruction loss - they predict future pixels and use that as supervision for the dynamics. TD-MPC skips this entirely. The latent model is trained end-to-end with value targets:

$$\mathcal{L} = \mathbb{E}[(\hat{V}(s_t) - V_t)^2]$$

where $\hat{V}$ is the predicted value from the latent state. No pixel prediction, no decoder overhead. Cleaner, faster. Relevant for our gripper work where pixel reconstruction might be wasteful - we care about task success, not fidelity of visual output.

## Planning with MPPI

Uses cross-entropy method or MPPI (Model Predictive Path Integral) for planning in the learned latent space. MPPI is sample-efficient and doesn't require differentiating through the dynamics model repeatedly. Each rollout is cheap because there's no decoder to run. Planning horizon usually 15-30 steps depending on the task. The value function learned from TD bootstrapping guides the planning objective.

## Versus Dreamer

[[DreamerV3]] gets impressive results on Minecraft and DeepMind Control Suite, but the reconstruction loss feels indirect for control. You're forcing the model to solve a harder problem (predicting pixels) as a proxy for learning good dynamics. TD-MPC is more direct: optimize for what you actually care about - cumulative reward.

That said, Dreamer's symlog and free bits tricks help with data efficiency on certain tasks. TD-MPC needs careful reward shaping. Not a clean win either way, but for our purposes - especially if we're building [[TD-MPC2]] as a baseline - the decoder-free approach is appealing. Less compute, fewer hyperparameters, task-focused.
