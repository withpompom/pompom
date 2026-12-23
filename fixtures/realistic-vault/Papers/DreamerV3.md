---
tags:
  - paper
  - research/world-models
  - paper/to-reread
authors: Hafner et al.
year: 2023
venue: arXiv
read: 2024-10-03
---

# DreamerV3

## One paragraph summary

Hafner et al. show that a single hyperparameter set works across 50+ tasks in Minecraft and Atari: learn a latent world model (RSSM) with discrete categorical latents, then planning-by-backprop through imagined trajectories to the policy head. The key innovations are symlog and free bits for the reward decoder, which stabilise training on sparse or long-horizon tasks without task-specific tuning. Scales to 100M parameters, trains on modest hardware. Feels like the maturation of the [[Dreamer v1]] line (v2 added categoricals, v3 adds robust numerics), but the compute cost for pretraining is still significant and I'm not convinced it fits gripper pixel streams cleanly.

## RSSM recap

The recurrent state-space model hasn't changed much since [[DreamerV2]]: encode observations $o_t$ into a latent prior $q(z_t | h_{t-1}, a_{t-1})$ and posterior $p(z_t | h_t, o_t)$, where $h_t$ is the RNN hidden state. Roll out the prior in imagination and predict rewards $\hat{r}_t$ and values $\hat{v}_t$ for the actor-critic update. In v3 the latents are still discrete categoricals (one-hot per dimension), not Gaussians like v1. The model loss is:

$$\mathcal{L}_{\text{world}} = -\log p(o_t | z_t) - \log p(r_t | z_t) - \log p(v_t | z_t) + \beta \, \text{KL}(q \parallel p)$$

Nothing surprising. The architecture is deep transformers or big MLPs depending on the task. What made me pause: they run 10M environment steps of pretraining before the policy even starts. For Minecraft that's feasible (simulator). For our soft gripper, 10M real steps is years of wall-clock time.

## Tricks that matter

Two things actually move the needle:

**Symlog and free bits.** The reward head predicts via a two-hot categorical over symlog bins, where symlog is $\text{symlog}(x) = \text{sign}(x) \log(|x| + 1)$. This compresses large values logarithmically and avoids learning separate scales per task. Free bits mean you only pay KL cost if posterior divergence exceeds a threshold (e.g. 1 bit). Together they stop the reward head from collapsing early in training. [[DreamerV3 symlog trick]] has the math. I sketched whether we port this into our own decoder but it feels like over-engineering for now.

**World model pretraining on task reward.** Rather than self-supervised reconstruction, they minimise world model loss + reward prediction loss jointly from the start. The model never needs to decompose into "what matters for this task" and "visual fluff". Cleaner. Trickier to ablate.

Other notes:
- Categorical latents discretise the posterior, making KL cost non-zero even with good priors (no posterior collapse). Feels like a feature, not a bug.
- They use large batch sizes (32-64) and long horizon imagination (15 steps, sometimes 25). This demands gradient checkpointing and mixed precision.
- Adam with warm-up; no exotic optimisation tricks.

The paper is honest: "we tried 50+ hyperparams, ran each task 5 seeds, and found one set that works." Feels a bit like overfitting to the task distribution (dense Atari + sparse Minecraft), but the diversity is real enough that I believe the claim.

## Does it fit our gripper data

Probably not directly.

- [ ] Gripper data is real sim, not Minecraft. Smaller action space (continuous in simulation, quantised on real). Shorter horizon (manipulation is ~10-20 steps, not 1000).
- [ ] We have ~500k steps of data currently. Model pretraining would burn through this quickly; we'd need more rollouts or sim-to-real transfer just to see policy emerge.
- [ ] Their tasks are visually diverse (50+ Minecraft / Atari). Ours is one workspace and a handful of object shapes. The symlog trick might not buy us much if rewards are well-scaled already.
- [ ] Latent world models work best on long-horizon reasoning. Our tasks are short: "pick up the block, place it here." Planning in imagination for 15 steps is overkill.

Better candidates: [[TD-MPC2]] (shorter horizon, MPC is more direct), or even [[IRIS]] if we can stomach the token cost, which [[Compute budget]] says we can't easily. Or just stick with learned models but smaller: 32M not 100M parameters.

- [x] Read main paper
- [ ] Check their code (clean, apparently)
- [ ] Run toy experiment with symlog vs naive MSE on one task
- [ ] Talk to Tom and Priya about baseline choice

## To reread

- Section 3.2: the free bits derivation is terse; need to check if threshold is learnable.
- Appendix on architecture: they use different model sizes for different tasks. Claim one hyperset, but really it's "one learning rate + schedule, tune model width per task". Slight overstatement.
- The ablation table. They remove symlog, free bits, categorical latents separately. Symlog + free bits together matter most. Categoricals help but less critical.
