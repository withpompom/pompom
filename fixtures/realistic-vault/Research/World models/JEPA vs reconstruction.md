---
id: dccm1g1hae
tags:
  - research/world-models/latent
  - idea
status: draft
project: Paper 2
---

# JEPA vs reconstruction

## Why bother

The reconstruction loss - pixel-level $L_2$ or perceptual - has been the default in world models since forever. Predict the next frame, measure how wrong you are, backprop. It works, but it's expensive. The decoder is huge. You're forcing the model to store useless detail in latent space: exact colour values, texture noise, things the policy doesn't care about.

[[I-JEPA]] is elegant: predict the *representation* of the next state, not the pixels. No decoder in the loop. Latent space only predicts latent space. It maps onto LeCun's argument about energy-based models and why reconstruction isn't necessary for learning structure.

For robot manipulation, do we actually need pixels at test time? No. We need structure. So why force it during training?

## Arguments for

**Efficiency**: No decoder at all during prediction. The whole forward pass is latent-to-latent. Faster inference, less memory. Matters when you're running long rollouts or on embedded hardware.

**Conceptual cleanness**: The model learns what matters for predicting the future state of the system. No pressure to reconstruct parts of the image that don't affect dynamics. The loss is directly aligned with the planning objective.

**Avoids redundancy**: With [[Frozen encoder or end to end]], the encoder is already under pressure to preserve information. Adding a decoder creates two pathways. JEPA removes that split incentive.

**Evidence from self-supervised learning**: Masked autoencoder style losses (like [[I-JEPA]]) work in vision. There's no reason this shouldn't transfer to temporal prediction. The masked prediction objective learns structure without reconstruction.

**Smaller latent spaces**: We've been using 256 or 512 dimensional latents with a big decoder. JEPA might work with tighter representations. Faster training, less overfitting.

- [x] Reread the JEPA paper for what they actually claim about scalability

## Arguments against

**Distribution shift at test time**: If the encoder is learned end-to-end on the prediction loss, and we switch to a policy at test time, there's no guarantee the encoder stays good on visual inputs it wasn't optimized for. With a reconstruction loss, the encoder is grounded in pixels. It has to be honest.

**Harder to debug**: With pixel reconstruction, you can visualize what the model thinks will happen next. The loss is interpretable - blurry predictions are obvious. With JEPA, if latent collapse happens, you can't easily see it in pixel space. [[Representation collapse]] was already nightmarish to debug.

**Manipulation might be different from vision**: In vision-only RL or simulation, JEPA makes sense. But in manipulation, you often care about precise affordances - grasping points, object boundaries. Those might need fine-grained spatial information that latent JEPA doesn't enforce.

**May need the decoder anyway**: For data efficiency or for auxiliary losses, you might want to reconstruct. Then you've learned JEPA, and you're adding a decoder on top anyway. Why not just use the reconstruction loss from the start?

**Our gripper data is small**: We have maybe 2K trajectories of real soft gripper video. Large models learn from large datasets. With small data, reconstruction acts as regularization - it's extra supervision.

> [!warning]
> The pixel reconstruction loss is annoying, but it's also been thoroughly debugged. JEPA is elegant in theory. In practice on our scale, we might be chasing elegance instead of solving the problem.

## Minimal experiment

Test on simulation first (so we can iterate fast). Keep everything else fixed: same architecture, same data, same training schedule.

- [ ] Baseline: current model with pixel reconstruction loss (MSE + perceptual)
- [ ] JEPA variant: replace decoder with latent $L_2$ loss on next frame latent
- [ ] Hybrid: JEPA loss + auxiliary reconstruction loss at low weight
- [ ] Compare on: 
  - rollout accuracy (predicted latent vs real latent at t+k)
  - downstream task performance (pick and place in sim)
  - latent collapse symptoms
  - convergence speed

If the JEPA variant doesn't collapse and matches or beats the baseline, we have something. If it collapses, we debug with [[Latent dynamics reading list]] techniques.

For the gripper, this would be more work - would need to reprocess the encoder - so leave that until we're confident.

Also: should test [[Latent JEPA for tactile]] on force/torque data in parallel. Tactile is lower-dimensional, might suit JEPA better.

## Open questions

- How much does the choice of $L_2$ in latent space matter? Should we use cosine similarity or some other metric?
- Does end-to-end training from scratch with JEPA lose the benefits we got from [[Frozen encoder or end to end]]?
- If we do JEPA, do we still need the slow VAE-style posterior during prediction, or does latent determinism become a feature?
- Can we visualize latent space predictions the way we can visualize pixel predictions? (Probably via decoder at eval time only?)

Talk to Priya about whether she's thought about this for her trajectory prediction work. Tom might have opinions on the robotics side.
