---
id: pg2jprfw3m
authors: Chi et al.
year: 2023
venue: RSS
read: 2024-11-18
---

Chi et al.'s 2023 diffusion policy paper is a solid approach to learning visuomotor control from demonstrations. The key insight is using a diffusion model to generate action sequences directly, rather than regressing to a single mean action. This handles multimodal behaviour naturally - when a task can be done multiple ways, you don't squash it into one blurry average. #paper #research/robot-learning

## Summary

Diffusion Policy models the action distribution $p(a_t | o_t)$ by iteratively denoising a sequence of $H$ actions conditioned on observations. The model predicts the noise added to a Gaussian-corrupted action sequence and uses reverse diffusion to recover clean actions. At inference, they use a receding horizon of 8 steps: predict 8 actions, execute the first one, then replan. Training uses the standard diffusion loss over timesteps $t \in [1, T]$:

$$L = \mathbb{E}_{t, \epsilon} \left[ \|\epsilon - \epsilon_\theta(a_t^{(t)}, t, o)\|_2^2 \right]$$

The approach is surprisingly general - works on image inputs, handles both discrete and continuous action spaces, and plays nicely with modern transformer and CNN backbones. They tested it on simulated reaching, pushing, and nut assembly; real robot arm tasks like block stacking and peg insertion. The results beat behaviour cloning and other baselines on success rate and generalisation. I spent a week reading [[DDPM]] and [[Diffusion policy basics]] to understand why this formulation works better than MSE regression when demonstrations cluster into multiple modes.

## Why multimodality matters

In real manipulation, tasks often have symmetries. Pick a nut from one of two piles - two valid strategies. Grasp a cup from the left or right side - equally good. If you have 10 demos where 5 use strategy A and 5 use strategy B, fitting a Gaussian regression head creates a mean that does neither, often failing both. Diffusion sidesteps this by learning the full conditional distribution and sampling from it at test time.

Chi et al. show this explicitly on a simulated cube pushing task where the object can be pushed either left or right to reach the goal. Behaviour cloning averages the two directions and pushes neither. Diffusion policy samples each branch cleanly. The effect compounds over a trajectory - one bad averaged action early on ruins downstream steps.

This is different from prior work like [[ACT and ALOHA]], which used action chunking and transformers to reduce error accumulation, and [[Mobile ALOHA]], which showed that pooling diverse data helps. Diffusion doesn't need chunking; the horizon handles temporal structure, and the denoising process naturally captures correlations between actions in a sequence.

## Architecture notes

The denoising network $\epsilon_\theta$ takes as input:
- Corrupted action sequence (batch of $H$ actions at diffusion timestep $t$)
- Diffusion timestep $t$ (sinusoidal embedding)
- Observation $o$ (encoded CNN or ViT features from the current image)

They use a 1D UNet with residual blocks and cross-attention to condition on observations. The action sequence length $H$ matches the horizon - typically 16 for simulation, 8 for real robot (receding horizon). Inference is either DDPM sampling (100 steps, slow) or DDIM (16 steps, faster, slightly lower performance).

The observation encoder can be frozen pre-trained ResNet or fine-tuned. They found that even simple CNNs work well if you give the model enough capacity in the denoising path itself.

One practical detail: action normalisation matters. Scale all actions to $[-1, 1]$ before diffusion, otherwise the scale of the Gaussian noise gets weird relative to action magnitude.

## Results table

| Task | BC Success | DP Success | Notes |
|------|-----------|-----------|-------|
| Sim reach (easy) | 95% | 96% | Negligible diff |
| Sim push (multimodal) | 42% | 89% | Two strategies |
| Sim assemble (6 dofs) | 28% | 72% | Error compounding |
| Real stack (sim trained) | 0% | 68% | Transfer is tricky |
| Real peg insert | 52% | 80% | Precision task |

> Success rate jumps when the task has multiple valid solutions or long horizons where errors accumulate.

## What Tom and I want to try

Tom's been wanting to test this on our soft gripper pick task - we have 50 demonstrations of picking different objects from a bin and placing them on a tray. The gripper compliance means there are genuinely multiple grasping strategies that work (grasp from above vs pinch side), so multimodality could help.

- [x] Clean up the demo dataset and render images
- [ ] Train a basic diffusion policy with $H = 8$ on the pick task
- [ ] Compare against our existing behaviour cloning baseline
- [ ] Debug: check that denoising is stable and inference latency is acceptable
- [ ] If it works, try freezing the image encoder and fine-tuning just the denoising network
- [ ] Experiment with DDIM sampling speed vs DDPM quality

I should also revisit [[Diffusion policy basics]] and [[扩散策略笔记]] to sharpen my intuition for hyperparameter tuning - noise schedule, number of diffusion steps, architecture size. Priya mentioned that Octo ([[Octo]]) uses diffusion heads too, so I should check their training recipe for ideas.

Sam asked about this over tea last week and I tried to explain it; I said "it's like asking the robot to denoise an action, 像给机器人一个魔法工具来逆转噪音" which is not quite right but he got the idea. Anyway, excited to see if it actually helps.
