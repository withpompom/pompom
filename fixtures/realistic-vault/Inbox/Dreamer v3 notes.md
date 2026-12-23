---
id: 3xacjn8q7r
tags:
  - clip
  - clip/paper
source: "https://arxiv.org/abs/2301.04104"
clipped: 2024-03-12
---

## Key idea

The headline is that they ran the whole thing on one hyperparameter set across Atari, Dreamer benchmarks, and Minecraft. That's genuinely impressive for a world model, and obviously the question is whether any of that generalises to gripper training. The core trick is symlog predictions on reward and value, which flattens the reward landscape and stops the head from dying. See [[DreamerV3]] for the full thing.

The latent dynamics are learned from video, which is what we're doing, but they're doing it at 64x64 and collecting diamonds. Our gripper generates maybe 100x100 depth and RGB in simulation; if we scaled that up the data volume would be silly. Hafner et al. also had the luxury of running on raw Atari frames, which is a solved problem. We're dealing with proprioceptive noise and contact state, which is different.

> "the world model should predict what matters for the task, not photorealism"

That's roughly their philosophy and I think it's right for us too.

## Latent dynamics

They use a discrete latent space, 32 dimensions, categorical. The prior is trained jointly with the world model to match the posterior, which is the standard VAE trick but applied to sequences. Reconstruction loss is MSE on symlog'd values:

$$L_{\text{recon}} = \sum_t || \text{symlog}(x_t) - \hat{x}_t ||^2$$

where $\text{symlog}(x) = \text{sign}(x) \log(|x| + 1)$. The idea is to compress large values (like high rewards or big visual differences) while keeping small changes visible. For the gripper, we'd probably apply this to depth error and force feedback, not to raw pixels.

- [x] Check whether symlog actually helps with our depth reconstruction
- [ ] Test on contact state prediction

The encoder is frozen after some point, I think around step 200k. They mention it reduces compute and "stabilises the latent world". I'm not 100% sure that applies to our setup because we have fewer frames and noisier observations. [[why is the loss flat]] - if we see a similar plateau I should check whether freezing helps or hurts.

One thing that worries me: they got away with a relatively small latent bottleneck (32d categorical) because Atari and Minecraft are visually sparse. For tactile + depth, we might need richer state representation. Or maybe not - the gripper only cares about object pose and compliance, not visual texture.

## Tricks worth stealing

Symlog for the reward head is the big one. Two-hot encoding of discrete rewards stabilises training further. We don't have discrete rewards yet (just continuous success metrics), but [[DreamerV3 symlog trick]] has the argument. Worth a try even if our rewards are messy.

Free bits for the KL divergence: they use a minimum rate of, I think, 1 bit per timestep, which prevents the posterior from collapsing to the prior. We're not using discrete latents the same way, but the principle - don't let the bottleneck die - is sound. Might be relevant if we switch to a categorical latent.

The fixed hyperparameters are mostly about learning rates and weight decay. Standard Adam stuff. What's interesting is that they claim one set works across very different domains, which suggests the world model is robust to domain shift within the visual reasoning class. Robotics is different (dynamics matter as much as vision), but if we're just using the world model for planning, maybe we can borrow the LR schedule.

- [x] Gather their exact hyperparams from the code release
- [ ] Run ablation on learning rate for our soft gripper experiments

Also: they use a model ensembles approach for value prediction, which hedges against overfitting in the latent space. We could do that too if compute allows, though our gripper videos are smaller.

## Things to try

First, apply symlog to our depth reconstruction loss and see if it reduces noise in the low end. We're losing precision on small gripper motions because MSE weights everything equally.

Second, steal the reward head architecture and try two-hot encoding even though we don't have categorical rewards. Might smooth out the loss landscape.

Third - and this is more speculative - try a discrete latent with similar dimensionality and see whether the prior-posterior matching helps us learn tighter representations. Our current setup is continuous Gaussian latent, which works, but the categorical approach might be more interpretable for debugging. [[Reading list robotics]] has some papers on discrete latents for manipulation that might be relevant.

- [ ] Port symlog into loss calculation, test on next gripper batch
- [ ] Implement two-hot reward head as proof of concept
- [ ] If time: run discrete latent experiment with 16-32 dims

The compute worry from the original DreameraV3 is still there - they were training on huge clusters - but our gripper data is smaller and slower to collect, so per-sample efficiency matters more than wall-clock time. If symlog actually helps, it's worth the implementation cost.
