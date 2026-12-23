---
id: 58ea0t8hs1
tags:
  - paper
  - research/robot-learning
authors: Florence et al.
year: 2021
venue: CoRL
read: 2024-11-26
---

Energy-based models for behaviour cloning sidestep the regression problem by learning $p(a|s)$ as an unnormalised density rather than predicting action means. Early work showed this beats explicit MSE loss on tasks with multimodal or discontinuous action distributions, where a single deterministic prediction fails. The model learns an energy function $E(s, a)$ and samples actions by drawing from the learned distribution.

## Summary

The core idea is that instead of regressing to a single action (or even a Gaussian), you learn a scoring function over the action space. At test time, you sample from this learned distribution, which naturally captures cases where multiple actions solve the problem equally well. Papers like Energy-Based Policies showed gains on pick-and-place and manipulation tasks with mode collapse in the action space.

## Why implicit

Explicit regression forces the model to average over modes. If grasping an object can succeed from two different angles, an MSE loss pulls the prediction toward some interpolated action that might fail at both. Implicit models instead learn which regions of action space are "good" conditioned on the state, letting you sample from the actual modes. This matters for [[Behaviour cloning compounding error]] where small deviations compound; at least you're not systematically biased toward the wrong mode.

## Training pain

The catch is that training these models is unstable. You need negative sampling: drawing bad actions and pushing their energy up. Getting the balance right between pushing down on demonstrated actions and pushing up on negatives is fiddly. Hyperparameter sensitivity is high. In practice we found convergence slow and sometimes erratic, especially early on. Worth it for the right problem, but not a general win.

## Versus Diffusion Policy

[[Diffusion Policy]] essentially solves the same problem - handling multimodal distributions - but via diffusion instead. Diffusion was more stable to train, scaled better to longer horizons, and became the go-to approach. [[ACT and ALOHA]] with action chunking also sidesteps the issue by predicting chunks rather than single steps. These days I'd reach for diffusion first unless there's a specific reason not to.
