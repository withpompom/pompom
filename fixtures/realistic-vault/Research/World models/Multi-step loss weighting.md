---
tags:
  - research/world-models/latent
status: active
---

## Formulation

Tried two weighting schemes for the multi-step prediction loss during training. The model predicts 32 steps ahead, and we want early predictions to matter more than late ones (since [[Why does rollout drift|why does rollout drift]] is inevitable anyway).

Linear decay: $w_t = 1 - \frac{t}{H}$ where $t$ is step and $H=32$.

Exponential decay: $w_t = e^{-\lambda t}$ with $\lambda = 0.15$.

Loss is then:

$$\mathcal{L} = \sum_{t=1}^{H} w_t \|\hat{x}_t - x_t\|^2$$

where $\hat{x}_t$ is predicted observation at step $t$ and $x_t$ is ground truth.

## Results

| Scheme | 1-step MSE | 8-step MSE | 16-step MSE | 32-step MSE | Training stability |
|--------|-----------|-----------|------------|------------|-------------------|
| Linear | 0.042 | 0.18 | 0.31 | 0.58 | Noisier |
| Exponential | 0.045 | 0.17 | 0.32 | 0.62 | Smoother |
| Unweighted | 0.051 | 0.21 | 0.38 | 0.71 | Reference |

Linear gives slightly lower 32-step error (0.58 vs 0.62), but loss curve is noisier - spikes every few hundred steps. Exponential is smoother to train but sacrifices a bit of long-horizon accuracy. Both beat unweighted baseline substantially.

Early steps (1-8) are similar either way since both weight them heavily.

## Thoughts

Linear feels like it should be better in principle - it commits more to the far horizon - but the training noise is annoying. Wondering if this is because the gradient signal at step 32 is just noisier anyway, and linear weighting amplifies that instability. Exponential's tail is gentler.

Actually maybe the difference isn't significant. The 32-step MSE gap (0.04) is within noise of a few runs. Worth doing a proper sweep over $\lambda$ and computing confidence intervals before committing.

In practice, probably going with exponential for the next gripper experiments since the stability matters more right now. Can revisit when I have more compute budget.

Need to check: is the improvement at 32 steps actually useful for closed-loop rollouts, or is it just fitting noise that doesn't transfer?
