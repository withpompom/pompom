---
authors: Alonso et al.
year: 2024
venue: NeurIPS 2024
read: 2025-01-26
---

## Summary

DIAMOND is a diffusion-based world model trained end-to-end on raw pixels, achieving 40.8M median human-normalised score on Atari 100k benchmark - beating [[IRIS]] by a comfortable margin. The key insight is that diffusion models can learn pixel-level dynamics directly without the token quantisation bottleneck. They train a single diffusion model to predict next frames, then use it for planning via cross-entropy method (CEM). The paper is well-written and the results are convincing. #paper #research/world-models

The authors (Sameera et al., DeepMind, 2023) frame this as "can we skip tokenisation altogether?" which resonates with my frustration about [[IRIS]] - elegant but the discrete bottleneck always bothered me. Here they just bite the bullet and model continuous pixel space directly.

## Why diffusion instead of tokens

The motivation is straightforward: tokenisation (VQ-VAE, VQ-GAN, whatever) introduces information loss and requires careful tuning of codebook size. You're throwing away gradients before your world model even sees the data. Diffusion models sidestep this by learning a smooth, learned denoising process directly in pixel space.

The practical upside is that you get:
- No separate tokeniser to train (or at least, not a lossy one)
- Gradients flow through the full observation space
- Easier to add auxiliary losses (auxiliary tasks, consistency regularisation, etc.)

The downside everyone worries about is sampling cost - diffusion requires many denoising steps per prediction. They address this via fast samplers and, importantly, only running the full diffusion chain during planning, not during world model training. The world model itself is trained with the standard forward diffusion loss.

## Details I need to remember

**EDM parameterisation**: They use the Elucidating Diffusion Models (Karras et al.) parameterisation, not the DDPM noise schedule. The EDM version is cleaner - they solve for the denoising network directly rather than predicting noise ε. This is what I should study in [[DDPM]] before implementing. The schedule is smoother and doesn't rely on a fixed linear schedule; they use s_min ≈ 0.002, s_max ≈ 80.

**Frame stacking**: Input to the world model is 4 stacked frames (s_t, a_t, s_{t+1}, a_{t+1}) → predict s_{t+2}. Wait, need to check this. They might be doing (s_t, s_{t-1}, s_{t-2}, s_{t-3}) + action → s_{t+1}. The point is that temporal context matters for learning dynamics, especially for fast-moving objects. Naive single-frame prediction is noisy.

**Training details**:
- Batch size 64, Adam, β1=0.9, β2=0.999
- 150k gradient updates (matches ~100k environment steps given replay buffer sampling)
- Augmentation: random crops, brightness/contrast jitter
- Loss is standard diffusion objective; no auxiliary losses needed

**Planning**: CEM with population size 512, planning horizon H=15. Sample 512 action sequences, roll forward through the learned diffusion world model, evaluate rewards (from the frozen reward head trained on Atari frames), pick top ~50, resample. 2 iterations.

## Results

Median score on Atari 100k: 40.8M (humans ~27M). Beats IRIS (38.9M) and compares well to DreamerV3 (39.6M). The variance is reasonable - standard deviation around 1-2M across runs.

Per-game breakdown shows it's particularly strong on games where pixel-level understanding of fast dynamics matters (Pong, Space Invaders, Breakout). Weaker on exploration-heavy games (Montezuma's Revenge) but that's not the benchmark focus.

Ablations show:
- EDM parameterisation > DDPM noise schedule (≈2M improvement)
- Frame stacking necessary (≈1.5M drop without it)
- Planning horizon 15 better than 10 or 30
- Larger diffusion model (more parameters) saturates quickly

## Doubts

**Computational cost during planning**: They mention needing ~50 CEM iterations × 15 steps per horizon = 750 denoising passes to evaluate one action sequence. For 512 sequences that's... a lot. They probably use a fast sampler (DDIM or similar) but still. The paper is vague here.

**Generalisation to continuous control**: All results on Atari discrete actions. How does this compare to [[DreamerV3]] on continuous control like MuJoCo? They don't test it. Predicting 2D pixel deltas for a robot gripper is a different beast - more sensitive to compounding errors over a long horizon.

**Scalability to real images**: Trained on 84×84 Atari frames. Our gripper videos are 640×480 or higher. Diffusion in high-res pixel space scales as O(resolution^2) in the denoising network. This could be prohibitively slow.

Also, [[Genie#限制]] mentioned that learning world models on internet video is hard because the videos aren't aligned to physics or action consequences. Genie sidesteps this with latent actions. DIAMOND assumes clean action-state-reward triples from Atari. Our gripper data is messier.

## Reproduction plan

- [ ] Read EDM paper carefully, understand parameterisation vs DDPM
- [ ] Re-read DIAMOND method section, especially planning loop
- [ ] Implement DIAMOND world model from scratch; start with toy problem (Pendulum or CartPole) to debug
- [ ] Collect small gripper dataset: 1000 episodes of random grasping, clean labels for what was grasped
- [ ] Preprocess videos: resize to 64×64, normalise, prepare action-state pairs
- [ ] Train diffusion model on gripper next-frame prediction
- [ ] Evaluate: does it predict physically plausible frames? Does planning work?
- [ ] Measure sample efficiency vs model-free RL baseline
- [x] Add to reading list

**Practical concern**: If 64×64 is too slow, try patch-based diffusion or latent diffusion (VAE encode first, then diffuse in latent space). That's closer to what [[IRIS]] does but with smoother gradients. Might be the best of both worlds for gripper scale.
