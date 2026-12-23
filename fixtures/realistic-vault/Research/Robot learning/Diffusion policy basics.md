---
id: av9mfvj4yy
tags:
  - research
  - research/robot-learning
---

## Core idea

Diffusion policy trains a neural network to denoise action sequences. The policy conditions on observations (images, state, whatever) and generates a sequence of actions, say 8 timesteps ahead, by starting from pure noise and iteratively denoising it. Each denoising step predicts the noise added at that level, and we train with [[Score matching in one page#Score function]]: the network learns to predict $\epsilon_t$ in the noisy action trajectory.

This is different from MSE regression (predicting mean actions directly). When the dataset has multimodal demonstrations, several valid ways to grasp an object, say, regression collapses to the mean, which is often invalid. Diffusion instead learns the full distribution. During inference, sampling from the denoised trajectory gives us one valid action mode at a time.

The conditioning mechanism is straightforward: concatenate or cross-attend the observation encoding with the noisy action embedding, then predict noise in the action space. So $\hat{\epsilon}(a_t^{noisy}, o, t)$ where $a_t$ is the action at diffusion timestep and $o$ is the observation.

## Training loop

Start with clean action sequences from demos. Add Gaussian noise: $a_t^{noisy} = \sqrt{\bar{\alpha}_t} a_0 + \sqrt{1 - \bar{\alpha}_t} \epsilon$, where $\epsilon \sim \mathcal{N}(0, I)$ and $\bar{\alpha}_t$ is the cumulative product schedule (linear, cosine, or whatever). Sample a random diffusion timestep $t \in [0, T]$ uniformly. Forward the network: $\hat{\epsilon}_\theta(a_t^{noisy}, o, t)$. Compute MSE loss:

$$L = \mathbb{E}_{a_0, \epsilon, t} \left[ \left\| \epsilon - \hat{\epsilon}_\theta(a_t^{noisy}, o, t) \right\|^2 \right]$$

Backprop and update. Standard diffusion training, nothing fancy. The key is that this objective automatically weights all noise levels, so the network learns coarse structure early and fine details later.

We typically run 50-100 epochs on trajectories from across the dataset. Batch size matters for stability. Tom's been getting good results with 32-64 trajectories per batch.

## Inference and speed

Generating an action sequence means starting with $a_T \sim \mathcal{N}(0, I)$ and iteratively denoising: $a_{t-1} = \frac{1}{\sqrt{\alpha_t}} \left( a_t - \frac{1 - \alpha_t}{\sqrt{1 - \bar{\alpha}_t}} \hat{\epsilon}_\theta(a_t, o, t) \right) + \sigma_t z$ for $t = T, T-1, \ldots, 1$.

With $T = 100$ diffusion steps, that's 100 forward passes per action sequence. For a 10 Hz control loop, which we need, that's too slow.

[[DDIM]] fixes this. DDIM uses a deterministic, non-Markovian reverse process that shares the same training objective but lets us skip steps. We can run 10-16 DDIM steps and still recover a reasonable sample. See [[Why does DDIM work]] for the why.

In practice: 100-step DDIM training, 16-step inference gets us ~50 ms per action generation on a decent GPU. Headroom. If we need faster, flow matching might help, [[Diffusion vs flow matching#Why flow might be faster]] covers that.

## Why multimodality matters

Regression baselines (even with learned variance) underfit multimodal distributions. Consider grasping: top grasp and side grasp are both valid. MSE loss pulls the network toward the average, which might be neither, a grasp angle between the two that drops the object.

Diffusion samples from the learned distribution. Each sample is an entire valid trajectory. We can sample multiple times and pick the best one (via critic or forward model), or just take one sample and trust it came from the learned mode.

This shines on manipulation datasets where multiple solutions are common. [[Diffusion Policy|diffusion Policy]] is Chi et al.'s visuomotor work that showed this empirically. Tom wants to test it on our soft gripper pick task, where we have demos from different operators with different strategies.

MSE also struggles with long horizon: prediction drift compounds. Diffusion's joint distribution over the sequence reduces that, though it's not magic.

## Open questions

- Why does 16 DDIM steps work so well when the schedule is trained on 100? Seems like extrapolation should hurt more.
- Can we use learned schedules, spend fewer steps on low-variance actions, more on high-variance ones? [[Diffusion transformer notes]] might have ideas if I write it.
- How much of the multimodality gain is genuine distribution learning vs. the inductive bias of the network architecture? Would need ablations.
- Soft gripper gripper's deformation is continuous, not discrete. Do we need action space preprocessing or is the diffusion model flexible enough? First task: just train it end-to-end and see.
