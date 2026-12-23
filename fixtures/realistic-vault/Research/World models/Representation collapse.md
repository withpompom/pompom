---
tags:
  - research/world-models/latent
  - research/world-models/runs
status: active
---

# Representation collapse

## Symptoms

Started seeing it mid-November. The VAE posterior was collapsing: KL divergence dropping to near zero within the first 500 steps of training, posterior variance flattening to numerical floor. The decoder was learning to ignore the latent entirely and reconstruct from nothing, basically. Loss plateau'd around 0.18 (reconstruction + KL), but the latent was dead.

First sign: rollout predictions were garbage even on short horizons (4-6 steps). The latent wasn't capturing anything useful about gripper state or object pose. Tried to debug by sampling from the prior and feeding into the decoder - got pixel soup. Sampling from the posterior worked fine, which confirmed the decoder was okay but the latent was carrying no signal.

Checked the KL term: was it scaled wrong? No, looked reasonable. Checked the data: balanced, no weird artifacts. Ran the same architecture on a different task (simpler, fewer degrees of freedom) and collapse still happened. Not a data issue then.

## Things I tried

**Free bits (Kingma et al., 2016).** Set a minimum KL threshold (lambda_min = 0.5) so the model can't push KL below that. Helped a bit - posterior variance climbed back up, KL sat around 0.3-0.4 instead of 0. But latent still felt inert. Planning success only went from 22% to 26%. Felt like I was just forcing the posterior to stay noisy without actually making it meaningful.

**KL warmup (beta scheduling).** Started with beta = 0, linearly ramped to 1.0 over 50k steps. The idea: let the model learn useful reconstructions first, only then add the regularization pressure. Helped a tiny bit (maybe 28% planning success) but the real problem didn't go away. See [[KL balancing]] for the deeper issue - my posterior was collapsing first regardless of warmup schedule.

**Stop-gradient on the prior.** The prior should be a simple isotropic Gaussian, but what if the encoder was gaming it by making the prior learn something? Tried stop_grad(prior_mean) and stop_grad(prior_log_var) during the backward pass on the KL term. Tiny effect, basically nothing. Confirmed the issue wasn't there.

**Reduced latent dimensionality.** Cut from 256d to 64d, thinking maybe the 256-d space was just too easy for the model to waste. Actually made it worse - collapse happened faster, planning dropped to 18%.

**Increased encoder/decoder capacity.** Thought maybe the bottleneck was too tight and the model was just giving up. Added more conv layers and wider MLPs. No change in collapse dynamics. This was frustrating.

**VQ-VAE style discretization.** Quick experiment: force the latent through a learned codebook. Helped with stability (KL didn't hit zero as hard) but the codes were meaningless and planning was 24%. Too much of a hack and I didn't like the approach anyway for this application.

## What worked

Spent an evening staring at the code and thinking about posterior-prior mismatch. The issue: my encoder outputs [mu_posterior, logvar_posterior]. The prior is fixed isotropic Gaussian [0, I]. But they're both initialized in the same way, and during early training the encoder is terrible, so mu_posterior starts near 0 and logvar_posterior negative. KL starts small. The decoder learns to ignore the latent because it gets nearly zero signal anyway. Once the decoder is good, the latent never gets a reason to carry information.

Solution: **explicit prior learning without divergence**. I added a separate encoder that maps observations to [mu_prior, logvar_prior]. Then:

```python
# During training, sample from posterior for reconstruction
z_posterior = reparameterize(mu_post, logvar_post)
recon = decoder(z_posterior)
loss_recon = mse(recon, target)

# KL between posterior and learned prior (not fixed Gaussian)
loss_kl = kl_divergence(mu_post, logvar_post, mu_prior, logvar_prior)

# Auxiliary: learned prior should stay close to fixed Gaussian
loss_prior_reg = 0.1 * kl_divergence(mu_prior, logvar_prior, 0, 0)

loss = loss_recon + beta * loss_kl + loss_prior_reg
```

This worked. The learned prior acts as a learned baseline, reducing the regularization pressure on the posterior at the start, but the prior-regularizer term keeps it from drifting too far from the fixed Gaussian. Within 2000 steps, KL stabilized around 1.2-1.8, posterior variance stayed healthy, and the latent was capturing real structure.

Planning success jumped to 48% on the same test set. Rollout stability improved noticeably (related to [[Why does rollout drift]]: the gripper pose is now actually in the latent).

## Still weird

The learned prior sometimes oscillates early in training (first 5k steps, loss_prior_reg bounces). Doesn't break anything but feels unstable. Might need to use a separate optimizer or different learning rate for the prior encoder.

Also, the latent is now carrying information, but I'm not sure how much is going to the learned prior vs. the posterior. Unclear if the posterior is still doing useful compression or if it's just learning the prior. Should instrument this properly.

## Next

- Ablate: what if I remove the prior regularizer? Does the learned prior drift?
- Look at what the learned prior is actually encoding. Visualize mu_prior over a trajectory.
- Check if [[Contrastive loss failed]] would work better now that the latent is alive. Maybe it was failing because the latent was dead.
- Tune the 0.1 scaling on loss_prior_reg. Currently feels like I picked it at random.
- Test on longer rollouts. Short-horizon planning is working, but need to see if this helps with [[Why does rollout drift]].
