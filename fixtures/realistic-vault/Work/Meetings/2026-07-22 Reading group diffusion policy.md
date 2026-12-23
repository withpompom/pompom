---
date: 2026-07-22
attendees: [Qiao, Priya, Tom, Wei, Dr Okafor]
---

## Paper summary

Ran through Janner et al.'s diffusion policy paper - 2023, fairly recent work. The core idea is treating action sequences as samples from a diffusion model rather than predicting them directly. Start with Gaussian noise, denoise iteratively to get a distribution over valid actions conditioned on observations. Appeals to me immediately: it sidesteps the mode-averaging problem you get with regression-based policies. The robot has to decide between multiple plausible actions; diffusion handles that naturally.

Paper shows results on Metaworld and real robot experiments - impressive performance across diverse manipulation tasks. They use CLIP embeddings for language conditioning, which is clever but not what we care about yet. The key technical contribution is showing that you can denoise in action space directly without needing a learned inverse model. Priya pointed out this is quite different from latent diffusion approaches.

Strengths: generalises well to unseen object shapes, handles multimodal action distributions, relatively sample efficient. Weaknesses: inference is slow (100 denoising steps in their setup), the paper doesn't deeply analyse failure modes on contact-rich tasks like what we do with the gripper.

## Training details

Training objective is standard: add noise to action trajectories, train a UNet to predict the noise. They condition on proprio + vision. Loss is just L2 between predicted and true noise. They use a variance schedule - linear in log space, starts at small noise, goes to large. Bit fiddly to tune properly.

For inference they use DDPM sampling. Start from pure noise at timestep T, iteratively denoise T-1, T-2, ... down to 0. Each step uses the learned network to estimate the score. Temperature parameter at inference lets you trade off exploration vs. exploitation.

- [x] Check if they release code (yes, on GitHub)
- [ ] Run their pretrained Metaworld model to see scaling
- [x] Ask Okafor about compute budget for full training

Classifier-free guidance is mentioned but not central to their results. Worth revisiting if we want language conditioning later.

## Code sketch

Basic denoising loop looks like this:

```python
def sample(model, noise_shape, timesteps=100, temperature=1.0):
    x = torch.randn(noise_shape)
    for t in reversed(range(timesteps)):
        alpha_t = get_alpha(t, schedule)
        sigma_t = get_sigma(t, schedule)
        # predict noise from noisy action
        noise_pred = model(x, t, obs)
        # denoise step
        x = (x - sigma_t * noise_pred) / sqrt(alpha_t)
        if t > 0:
            x = x + sqrt(sigma_t**2) * torch.randn_like(x) * temperature
    return x
```

They wrap this in a policy class. At inference time you just call sample() once per environment step. The observation encoding is separate - ResNet or ViT backbone, frozen from pretraining. Pretty modular.

## Comparison with our approach

See [[2026-06-10 Reading group latent dynamics]] - we've been thinking about how to predict future states and then plan in that space. Diffusion policy is orthogonal: it doesn't predict states at all, it directly conditions on current observation and outputs action sequences.

The advantage over our world model: no compounding error across timesteps, which was Tom's original concern. You're not unrolling predictions. But the tradeoff is you lose explicit state representation - harder to debug what the policy is thinking about.

Discussed with Priya and we sketched a hybrid: train the diffusion policy but also track what happens in the world model latent space. Compare predictions vs. outcomes. This lets us analyse failure modes that the diffusion policy might hide.

Relates to our earlier notes [[2026-07-09 世界模型讨论|世界模]] - we were worried about 64-step predictions accumulating error, so we cut to 16 steps. Diffusion might let us stay longer-horizon without that problem. But we should verify empirically.

## Who tries what

- [ ] Wei will implement the basic diffusion policy from scratch. Good learning exercise, and we want to understand every line. Should take 2-3 weeks.
- [x] Tom runs their released code on our Metaworld benchmark for baseline comparison.
- [x] Marta sourced the compute: we have one A100 for 2 months, enough for one full training run.
- [ ] I'll adapt it to our soft gripper experiments. Will need to retrain from scratch on our dataset - they only provide Metaworld weights. Start with 50-step denoising, see if that's fast enough for closed-loop control.
- [ ] Priya will write the logging code to track diffusion steps during inference, so we can visualise the denoising trajectory in latent space.

First milestone: get Wei's version working on toy task (reaching), then move to real arm by mid-September. We're not committing to this for the paper yet - this is exploration. But if it works on contact tasks, it changes everything.

See [[2026-07-22]] for today's lab notes.

#work/meeting #work/reading
