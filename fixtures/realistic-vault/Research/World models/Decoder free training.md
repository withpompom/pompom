---
id: 2hck1n0h73
tags:
  - research/world-models/latent
  - idea
status: draft
---

# Decoder free training

## Motivation

Been thinking about whether we actually need the pixel decoder. The standard pipeline is: encode frame to $z_t$, predict $z_{t+1}$ in latent space, decode back to pixels, compute reconstruction loss. But the decoder feels like a bottleneck - it's expensive, and it forces the latent to contain all pixel-level detail when we mostly care about task-relevant structure.

The idea: skip the decoder entirely. Train the dynamics model using only reward signal and consistency losses. For manipulation, we don't need to reconstruct the scene; we need predictable latents that correlate with action outcomes. This is close to [[JEPA vs reconstruction]] thinking, but more aggressive.

## Losses

The setup would be:
- Reward prediction loss: $\mathcal{L}_{reward} = (r_t - r_{pred}(z_t))^2$
- Temporal consistency: $\mathcal{L}_{consistency} = ||z_{t+1} - f_\theta(z_t, a_t)||^2$
- Action reconstruction (optional): predict the action taken from state difference $(z_{t+1} - z_t)$

No pixel decoder means we rely on the encoder (trained on some pretext task or frozen) to give us reasonable representations, then dynamics + reward head. Simpler, faster.

The risk is that nothing forces the latent to actually capture the world state versus just memorising reward patterns or action sequences.

## Collapse risk

This is where [[Representation collapse]] becomes acute. Without the decoder as a bottleneck, there's no pressure on the latent to maintain consistent structure across time. The model could collapse to a trivial solution: e.g., dynamics model ignores $z_t$ entirely and just predicts based on $a_t$; or latent variance shrinks to near-zero and the consistency loss becomes meaningless.

Tried: adding explicit variance regularisation, but that fights the reward loss. The encoder pushing toward low-variance codes to match targets doesn't help either.

Intuition: maybe we need auxiliary reconstruction after all, or at least some form of next-frame prediction in latent space to force the model to learn structure. Or the consistency loss needs to be much more carefully weighted than I thought.

Planning a small experiment: train with and without pixel decoder on simple reaching tasks, measure latent rank and action predictability. If decoder-free collapses immediately, we have our answer.
