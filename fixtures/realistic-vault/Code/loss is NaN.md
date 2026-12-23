---
tags:
  - code/pytorch
---

# loss is NaN

Been stuck on this more times than I want to admit. Each time it feels new. Here's what actually works.

## First steps

Stop and reproduce it. Run the exact same command twice. If it only happens once, seed issue - see [[reproducibility seeds]]. If it happens every time, something is actually wrong in the code or data.

Check the log. Where exactly does NaN first appear? Which loss term? Validation or training? Which epoch or step? Don't guess. Grep the output or write to a file if the terminal scrolls too fast.

```python
# Add early in the training loop
if torch.isnan(loss).any():
    print(f"NaN at step {step}, loss={loss.item()}")
    print(f"  pose_loss={pose_loss.item()}")
    print(f"  recon_loss={recon_loss.item()}")
    print(f"  kl_loss={kl_loss.item()}")
    sys.exit(1)
```

This will blow up training but you see exactly which term died first.

## Detect where

NaN spreads like a virus. By the time you see it in the final loss, it could have started anywhere in the computation graph. Narrow it down systematically.

- [ ] Add print statements before and after each major operation. Does the input to the encoder have NaN? Does the output?
- [ ] Check intermediate tensors: logits, hidden states, attention weights. Print `(t.min(), t.max(), t.mean())` for a quick smell test.
- [ ] Use `torch.isnan(t).any()` and `torch.isinf(t).any()` to catch both.
- [x] Once you know the layer, check the weights and gradients. `model.layer.weight.isnan().any()` before the backward pass.

If the NaN appears in gradients but not activations, it's usually overflow in the backward pass. If it appears in activations, something in the forward pass blew up.

Watch the magnitude of values flowing through. If you see numbers like $10^{38}$, you're one multiplication away from infinity.

## Usual suspects

**Log of something near zero.** Most common. If you have `torch.log(x)` anywhere, x will eventually hit values close to 0 during training. Always do `torch.log(torch.clamp(x, min=1e-8))` or add a small epsilon: `torch.log(x + 1e-8)`.

```python
# Bad
log_std = torch.log(var)

# Good
log_std = torch.log(torch.clamp(var, min=1e-6))
# Or
log_std = self.log_std  # Directly learn log_std, not var
```

**Division by zero.** Less obvious than it sounds. Check any `x / y` where y could be zero. Normalisation layers, loss weighting, anything.

**Softmax of very large numbers.** This one is subtle. Softmax is stable by design in PyTorch, but if you're computing cross-entropy with unnormalised logits, make sure you use `F.cross_entropy(logits, target)`, not `F.softmax(logits) * target` and then log. The built-in function does it safely.

**Precision mismatch.** If you mixed fp32 and fp16, or switched to bf16 mid-training, things can break. See [[bf16 vs fp16]]. Autocast in PyTorch is usually safe, but watch the critical operations. For us, the world model needed bf16 throughout after some NaN issues early on.

**Unclipped log-std in VAEs.** The prior network outputs $\log\sigma$. If it learns to output very negative values, $\sigma$ becomes tiny, and sampling or KL divergence blows up. Always clamp:

$$\log\sigma_{\text{clipped}} = \text{clamp}(\log\sigma, -5, 2)$$

Different bounds work, but start with that range.

**Dead parameter.** A weight hasn't updated in 100 steps. Check learning rate, check if the parameter is in the optimizer's param_groups. Happened to me once with a separate encoder that I forgot to add to the main optimizer.

## The depth image day

Lost half a day to this. Training looked fine for 30k steps, then NaN. Spent hours checking everything above. Turned out the depth images in the validation set had a few completely black frames - pixel value 0 everywhere. Reconstruction loss exploded on those frames because the model was predicting any non-zero value.

The real issue: when I computed the normalisation stats for the depth images, I included those bad frames. So the normalisation was already broken. One frame in 200 was poisoned.

- [ ] Visualise a sample batch. Actually look at the images or point clouds or whatever you're feeding in.
- [ ] Check data loading. Print the first few frames from both train and val.
- [x] Sanity check the data statistics. If mean or std looks suspiciously small or large, something's wrong.

For sensor data especially - depth, lidar, IMU - corrupted frames happen. A camera might return all zeros on startup, or all max value if saturated. Check the raw files.

## Prevention

- [ ] Always clip operations that can blow up: log, sqrt, division.
- [ ] Use [[reproducibility seeds]] to make sure you can trace the exact conditions when NaN appeared.
- [ ] Validate on a small fixed batch during training, not the whole validation set. Spot check a few frames by eye each epoch.
- [ ] Monitor weight and gradient norms. Add a wandb log of `layer.weight.norm()` for each layer. If a gradient goes from 0.1 to 100 in one step, something overflowed.
- [ ] For latent models with sampling, [[Latent rollout NaN hunt]] has a concrete example of how exploding prior variance can cause NaNs only in the rollout phase, not in single-step prediction.
- [ ] Test edge cases: what happens at step 0 before any training? What about the last batch if it's smaller?
- [ ] If you're training on a cluster and results differ, seeds might not be set in the data loader. Check [[reproducibility seeds]] for the worker_init_fn setup.

Once you fix it, leave the debugging code in for a few runs. Too easy to fix it once and have it come back in a different form.
