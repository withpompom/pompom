---
id: f6vmcnm7t4
status: draft
---

# DreamerV3 symlog trick

## What symlog does

Symlog (symmetric logarithm) is a simple transformation that squashes large reward values without destroying gradient flow near zero. The formula is $\text{symlog}(x) = \text{sign}(x) \log(1 + |x|)$, and the inverse is $\text{symexp}(y) = \text{sign}(y) (\exp(|y|) - 1)$. 

The trick stabilises the reward head by preventing it from predicting wildly scaled values. Most of our sparse grasp rewards are either 0 (failure) or 1 (success), but occasionally we get rewards up to maybe 3 or 4 from partial contact bonuses. Without symlog, the network has to learn the mean and variance across this weird distribution - it tends to hedge toward 0.5 everywhere. With symlog, the prediction task becomes more well-conditioned. You predict in log-space where the range is compressed, then transform back.

See [[Dreamer notes]] for other stability tricks worth pulling in.

## Two-hot targets

Two-hot encoding is the companion trick. Instead of predicting a single scalar reward, you discretise the target into $K$ bins and make the target a two-hot vector - put mass on the two bins bracketing the true symlog reward:

$$\text{target} = \alpha \cdot e_i + (1 - \alpha) \cdot e_{i+1}$$

where $e_i$ is one-hot on bin $i$ and $\alpha$ interpolates linearly. This forces the head to learn a proper distribution over reward space rather than collapsing to a point estimate. Cross-entropy loss on the two-hot target is much more stable than L2 on raw scalars.

## Try on gripper reward

We should port this. [[Reward head is lazy]] showed our head basically outputs 0.5 everywhere on the gripper grasp task - textbook lazy behavior. Symlog + two-hot might fix it without reweighting hacks. The reward is mostly binary (grasp success yes/no) so we'd only need maybe $K = 32$ bins. Worth trying on Tom's latest model before we add complexity elsewhere. #research #research/world-models/latent
