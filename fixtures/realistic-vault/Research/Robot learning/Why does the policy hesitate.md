---
id: vgydh49h1k
tags:
  - research/robot-learning
---

# Why does the policy hesitate

## Symptoms

The soft gripper policy stalls for 0.5-1.5 seconds hovering above the target object before committing to a grasp. Happens consistently on real hardware but not in sim. Not a hard crash - the arm maintains position, then suddenly descends and grasps. Saw this across three different object shapes yesterday (cup, block, banana). Tom's latest rollouts show the same pattern.

The stalling doesn't correlate with gripper width uncertainty or depth noise - checked that first.

## Hypotheses

**Multimodal demo averaging.** We trained on mixed demos where sometimes we approach slowly, sometimes we reach directly. The diffusion model might be sampling from the mode-covering tail of the distribution rather than committing to one strategy. With [[Diffusion policy basics]], we deoise over 100 steps, and if the training data sits on a true multimodal manifold, averaging could produce this hanging behavior. Priya's intuition.

**Latency cascading.** We have [[Control loop latency]] of 140 ms on the real arm. If the policy is trained to expect zero-latency feedback, it might be issuing contradictory commands during the approach - the delayed proprioception makes it look uncertain. Could explain why it "recovers" once the object is closer (better depth signal).

**Temporal mismatch in action chunks.** Our demos were collected at 10 Hz but deployed at 30 Hz. The diffusion model outputs 16 actions, and we're maybe holding the denoised sequence too long or re-inferencing at the wrong cadence. Less likely but worth checking.

**Depth noise confusing the encoder.** Related to [[Real robot failure log]] - we've had gripper failures from noisy depth. Maybe the hesitation is the policy genuinely uncertain, not stalling.

## Tests to run

- [x] Log policy logits / action variance during the hover phase
- [ ] Retrain on filtered, unimodal subset of approach demos only
- [ ] Add 140ms simulated latency to training, re-evaluate
- [ ] Test at 10 Hz deployment frequency to match data collection
- [ ] Visualize learned action-space PCA during hesitation vs commit
