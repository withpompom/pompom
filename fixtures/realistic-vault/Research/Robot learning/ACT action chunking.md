---
id: tevn8kky4k
tags:
  - research
  - research/robot-learning
---

# ACT action chunking

## What chunking does

ACT predicts action chunks - sequences of 100 timesteps at once - rather than single actions. The idea is dead simple: instead of regressing the next action given observation at t, predict the next 100 actions given obs at t. On bimanual tasks this matters because [[Behaviour cloning compounding error]] shows how single-action prediction drifts the robot off-distribution fast. With chunks, you're committing to a sequence that was seen in the demos, so the robot doesn't veer into regions where the learned dynamics are garbage.

On [[ACT and ALOHA]] they showed this works well on real ALOHA rigs - tasks like opening a cup lid or threading needles. 50 demos was enough. The gripper predictability is better when both arms move together under a single chunk prediction rather than being corrected independently every step.

## Temporal ensembling

ACT uses a transformer with temporal ensembling: queries the learned world model at multiple future timesteps within the chunk and aggregates the predictions. This reduces noise from any single timestep. Instead of one noisy action prediction at t+50, you get multiple predictions and average them. It's a bit like how diffusion models work - you're not betting everything on a single forward pass.

The chunk length of 100 is tuned for the task horizon. Longer chunks capture the full motion, but if you go too long the transformer loses temporal coherence.

## Compared with diffusion policy

[[Diffusion policy basics#Open questions]] frames action prediction as iterative denoising from random noise. Diffusion recovers multimodal distributions but requires many DDIM steps. ACT is more direct - one forward pass, get the whole chunk. On smooth, deterministic tasks like manipulation, ACT is faster at inference and trains faster.

But diffusion is more general when the demos are noisy or multimodal. ACT assumes the demonstrations are clean trajectories. If we ever have messy real robot data we might need diffusion's flexibility.

Worth revisiting [[睡前想到 action chunking]] at some point - the idea of chunking in the world model itself, not just action prediction. Unsure how that connects to planning though.
