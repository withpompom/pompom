---
id: v7da79p7jc
tags:
  - research/world-models/latent
status: draft
---

# Categorical latents 32x32

## What changed

Replaced the Gaussian latent bottleneck with a 32×32 categorical grid where each cell has 32 categories. Using straight-through estimators for gradients - just pass the argmax straight through during backprop, no Gumbel-softmax softness. Much simpler than what I was doing before.

The motivation: Gaussian latents compress everything into a single vector, which feels wasteful for spatial predictions. A categorical grid lets different regions of the latent space encode different parts of the scene structure. Also wanted to test whether [[Stochastic vs deterministic latents|stochastic vs deterministic latents]] generalises beyond my earlier Gaussian experiments.

Loss is standard cross-entropy on the categorical distribution plus a commitment loss to keep the codebook usage reasonable:

$$\mathcal{L} = \mathcal{L}_{CE} + \beta \|\mathbf{z} - \text{sg}(\mathbf{e})\|^2$$

where $\mathbf{e}$ are codebook vectors and sg is stop-gradient.

## First results

Rollouts are noticeably sharper - the model isn't smearing predictions the way it did with Gaussians. On a simple pushing task the first 16 frames look crisp, gripper poses decode cleanly. This is what I was hoping for.

Training is noisier though. The loss bounces around more, especially early on. Gradient flow through argmax is binary (either 0 or not), so small weight changes don't smooth the output smoothly. The commitment loss helps but it's a hyperparameter I have to tune.

Reconstruction loss plateaus slightly higher than Gaussian, probably because I'm not being careful enough about codebook collapse. Only ~18 of the 32 categories get used regularly.

## Worries

Straight-through estimators are biased - the gradient doesn't match what you'd compute if you actually differentiated through argmax. Might be fine for rollout quality but I don't trust it yet for long-horizon planning.

Need to check against [[Dreamer notes]] tricks. Dreamer uses unimix categorical which is a bit different. Maybe that handles the training noise better.

Also: am I actually getting spatial structure in the latent grid or just rediscovering a dense code? Need to visualise what different grid cells are learning.
