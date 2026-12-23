---
id: 5w9kpe9kt8
tags:
  - research/world-models/latent
  - research
status: active
project: World model paper
---

# Latent dynamics reading list

## Core

PlaNet (Schaal et al., 2018) - solid baseline, the original learned world model in pixel space with a planning component. Quick read but dated; VAE latents feel clunky compared to what came after. Showed the idea works at all.

Dreamer v1 (Hafner et al., 2020) - introduced the RSSM, which is still the backbone of most latent dynamics work. Dense notes here elsewhere. The key insight is separating deterministic and stochastic state; recurrence handles temporal dependencies without a transformer. Prediction head can be learned in latent space which cuts cost drastically. Still reread this one.

Dreamer v2 (Hafner et al., 2021) - improved the actor-critic and added the imagination-augmented critic. Better sample efficiency. The world model itself is similar to v1 but tuning is better. Useful for tricks but v3 supersedes it.

Dreamer v3 (Hafner et al., 2023) - symlog predictions, free bits at 1.0 (not 0.1), unimix categorical for stochastic state. See [[Dreamer notes]] for what actually moved the needle on my own runs. Planning is now with MuZero-style value prediction. This is the version to build on; most recent improvements are here.

TD-MPC2 (Hansen et al., 2024) - planning by differentiating through the learned dynamics model directly rather than using Monte Carlo tree search or shooting. Elegant. Cost is higher but latency is lower, which matters for real robots. The model itself is a transformer dynamics model, which I'm still deciding about vs RSSM - see [[RSSM vs transformer dynamics]]. Likely read more deeply before paper 2.

| Method | Latent? | Planning | Key contribution | Reread? |
|--------|---------|----------|------------------|---------|
| PlaNet | VAE | CEM | End-to-end | Maybe |
| Dreamer v1 | RSSM | MPC | Learned world model | Yes |
| Dreamer v3 | RSSM | Value | Symlog, free bits | Yes |
| TD-MPC2 | Transformer | Differentiable | Gradient-based planning | Probably |
| Genie | Tokenizer + AR | Rollout | Discrete, scalable | Skim |

#research/world-models/latent

## Video prediction side

PredNet (Lotter et al., 2016) - ConvLSTM for video prediction. Early work, not really a world model in the control sense, but shaped how we think about hierarchical latent structure. Skim only.

Video Transformer (Weissenborn et al., 2021) - predicts pixels autoregressively with a transformer backbone. Scales better than RNNs but slower than latent models. Useful reference for why latent space is necessary for planning.

RSSM vs transformer dynamics comparison - ran this myself on pick-and-place data. See [[RSSM vs transformer dynamics]]. Transformer wins on prediction horizon (16 steps) but RSSM is 3x cheaper and more stable in closed-loop. Still undecided for paper 2.

- [x] Benchmark transformer on our gripper data
- [ ] Train RSSM variant with same capacity as transformer

## Planning in latent space

MuZero (Schaal et al., 2020) - plans by learning a model that predicts value and policy without reconstructing observations. Influenced Dreamer v3. The key is that you don't need the world model to be pixel-accurate; it only needs to predict value correctly. Skim the MuZero paper but read Dreamer v3's use of the idea.

Latent Plan Diffusion (Li et al., 2023) - uses diffusion in latent space to generate action sequences. Interesting but feels orthogonal to what we're doing; action distribution might not need diffusion for manipulation. Low priority.

Genie (Sinha et al., 2024) - learns a discrete tokenizer and an autoregressive world model in token space. Scales to video but slower than continuous latent models. The discreteness is interesting for interpretability but adds complexity. Skim for ideas about discrete latents.

- [ ] Check if discretization helps with contact dynamics

## Reread before paper 2

- [[Dreamer notes]] - symlog predictions will likely help with our multi-scale manipulation targets. Free bits tuning matters.
- Dreamer v3 paper itself, especially the new actor-critic and how it handles imagination rollouts. Our contact-aware auxiliary loss needs to sit somewhere in this pipeline.
- [[RSSM vs transformer dynamics]] - decision between the two will shape architecture choices early. Redo comparison with contact labels if using RSSM.
- TD-MPC2 for differentiable planning - might be worth trying for real-time gripper control instead of shooting.

See [[Paper 2 outline|paper 2 outline]] for what we're actually building. The latent dynamics choice locks in by end of February if we want October submission.

Also: check [[World model reading list]] for anything I missed in related areas (pixel prediction, auxiliary losses, generalization).

## Skip for now

Dream-to-Control (Racanière et al., 2017) - older, subsumed by Dreamer.

Self-Supervised World Models (Pathak et al., 2016) - not directly about latent dynamics; more about representation learning. Maybe revisit after paper 2.

Vision Transformer as world model - there are a few papers trying this, but they're mostly slow. Skip unless we pivot away from RSSM/transformer decision.

- [ ] Revisit after October
