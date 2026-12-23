---
tags:
  - research/world-models/latent
---

# Dreamer notes

## Tricks

The v3 paper has three genuinely useful tricks that I'm stealing directly:

**Symlog predictions.** Instead of predicting raw observations, predict $\text{symlog}(x) = \text{sign}(x) \log(1 + |x|)$. Scales down large values naturally without clipping. Makes the loss more stable when you have reward or image variance all over the place. Implementation is trivial but the effect on training curves is real.

**Free bits at 1.0.** The KL term $\beta D_{\text{KL}}(q_\phi(z|x) \| p_\theta(z))$ wants to collapse the posterior. Free bits says: don't let KL go below some threshold (they use 1.0 nats per dimension). Stops the posterior from dying early. Related to [[KL balancing]] but simpler to tune.

**Unimix categorical.** When sampling from the categorical latent, mix in a uniform distribution with small weight. Avoids posterior collapse on discrete variables and gives the model "permission" to use more of the latent space. Costs almost nothing.

## What helped me

Symlog made the biggest difference in our soft gripper runs. The reward signal is sparse and jumps around, and raw prediction was fighting itself. With symlog the model stops trying to predict the noise floor accurately.

Free bits at 1.0 fixed the thing where my posterior was collapsing within 50k steps. I'd been tuning $\beta$ obsessively, see [[KL balancing]], when the answer was just to set a floor. Feels like cheating but it works.

## What didn't

Unimix was marginal for us. Our latent space is fairly small (256 dims) so the model uses it anyway. Might matter more if we scale up.

I also tried their learning rate schedule (warming up over 1000 steps) and it made no difference. Our setup is stable enough that constant LR works fine.

Need to revisit the full v3 setup against [[DreamerV3]] and understand what else might transfer. Also should reread the latent dynamics papers in [[Latent dynamics reading list]] before deciding how much of this we carry forward to [[Dreamer notes (Robot learning)]].
