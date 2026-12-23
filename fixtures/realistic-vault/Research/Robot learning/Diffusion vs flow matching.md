---
id: e3918rpabs
tags:
  - research/robot-learning
---

Watched the pi0 talk again. Flow matching keeps nagging at me - it's basically what they're doing for the action head, and I think there's real potential for our gripper work.

## Differences

The core difference: [[Diffusion policy basics]] learns to denoise a random noise distribution to actions via a score network. It's elegant but needs many steps - we're stuck doing 16-step DDIM to stay real-time. Flow matching instead learns a velocity field that transports actions along straight paths from noise to data. The trajectory is deterministic given the noise sample, so the math is cleaner:

$$\frac{dx}{dt} = v_\theta(x_t, t, obs)$$

where $v_\theta$ is the learned velocity. Diffusion approximates this with discrete denoising steps; flow matching makes it the primary object.

## Why flow might be faster

Straight paths through the latent space should need fewer steps. Diffusion's denoising is iterative noise removal - you're essentially doing gradient ascent on the score, which meanders. Flow matching's velocity field can point more directly toward the target action distribution. pi0's authors claim 4-8 steps vs our 16. If that holds on our multimodal demos (which killed basic MSE regression), it's a significant win for real-time gripper control.

The other angle: velocity regression is easier to optimize than score matching. [[Flow matching#Idea]] shows the derivation is more stable. My maths on this is still shaky but the intuition feels right.

## Experiment

Plan: take our soft gripper dataset (pushing + grasping sequences, high variation in contact dynamics) and implement both diffusion and flow policies with matched architectures. Condition on visual obs only first - simplify. Run on the same 16 demonstrations that made Priya's diffusion version work, then scale to the full set.

Success metric: inference steps needed for same action quality, plus wall-clock time on the real hardware. If flow does 8 steps cleanly, we ship it. If not, at least we'll know why.

Need to check pi0's code for their velocity head implementation - probably can adapt it directly.
