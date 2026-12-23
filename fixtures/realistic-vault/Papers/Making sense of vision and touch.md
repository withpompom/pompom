---
tags:
  - paper
  - research/robot-learning
authors: Lee et al.
year: 2019
venue: ICRA
read: 2024-03-21
---

# Making sense of vision and touch

## Summary

Lee et al. (RSS 2023) tackle peg insertion with a multimodal fusion of vision, force, and proprioception. The gripper and insertion task are relatively simple (rigid peg, rigid hole), but the fusion strategy is clean. They train a world model that predicts next-frame image, force, and joint positions from current observations and action. The model learns to fuse modalities through self-supervised objectives rather than hand-crafted weighting. Key result: the fused model outperforms vision-only or force-only on the real robot, especially when insertion angles are slightly off.

The paper interests me because we're starting to think about tactile sensing on the soft gripper. Unlike Lee et al.'s rigid gripper with a force-torque sensor, we have distributed contact and compliance. The architecture ideas could transfer, but the tactile signal itself is messier. They use proprioception (joint encoders) + F/T sensor (Axia80); we might use [[GelSight]] or [[DIGIT]] on the fingers plus maybe a pressure array. The fusion objectives, though, are model-agnostic.

- [x] Read Lee et al. RSS 2023 paper
- [ ] Check if they released code
- [ ] Map their setup to our soft gripper constraints

## Self-supervised objectives

The genius move: instead of weighting loss terms by hand, they let the model learn which modalities matter for prediction. Training objective is a weighted sum of reconstruction losses:

$$L = w_v L_v + w_f L_f + w_p L_p$$

where $L_v$ is image reconstruction (latent MSE), $L_f$ is F/T prediction, $L_p$ is proprioception. The weights $w_*$ are learned as auxiliary variables during training. Turns out, early in learning, the model relies more on vision; later, as the task gets subtler (deep insertion, high friction), force becomes dominant.

This is neat because we don't have to guess how much to trust tactile noise. The model self-corrects. In their ablation, removing force during training (setting $w_f = 0$) hurts generalization to perturbed insertion angles.

Practical note: they use a variational bottleneck in the encoder, which helps disentangle modalities. The encoder has separate pathways for each modality, then a shared latent, then the decoder predicts all three outputs.

> [!note]
> Self-supervised fusion might let us avoid tuning the camera-to-tactile weighting by hand. We could start with many small tactile sensors and let learning prune which ones matter.

One concern: does this scale to many modalities? They have three; we might have 4-6 (wrist camera, hand camera, GelSight on each of two fingers, maybe pressure). No regime where they tested that.

## Fusion architecture

Encoder-decoder structure:

- Separate pathways per modality (CNN for images, small MLP for F/T and joint angles).
- Bottleneck layer: 128-dim latent, 正态分布 prior for VAE loss.
- Decoder: parallel heads for image, F/T, proprioception.
- Action is concatenated at the decoder.

They train on 30 min of teleoperated insertion demonstrations, split into 50k trajectories of 8 frames. Model predicts next frame given current frame + action. At test time, they use the model inside an MPC loop: optimize action sequences to maximize predicted force in the insertion direction.

Key detail: they don't use the learned weights $w_*$ at test time. The trained model just predicts all modalities, and task reward uses whichever signals matter. So the weights are a training trick to balance gradients, not part of the policy.

The architecture is standard, almost vanilla. No attention, no transformer. Just the fusion weighting is the novelty.

## Tactile on soft fingers

We want to add touch to our peg insertion task (or, more generally, dexterous manipulation). Unlike Lee et al.'s scenario, soft compliance means:

1. Contact geometry is distributed, not a single force vector.
2. Temporal dynamics are slower (gel deformation vs. rigid sensor tick).
3. Calibration is harder (gel ages, temperature drift).

Options:
- [[GelSight]]: high-res contact shape. Problem: the gel is soft, and mounting it stiff in a soft finger reduces compliance. Trade-off.
- [[DIGIT]]: cheaper, smaller. Same trade-off.
- Distributed pressure array (FSR, capacitive): Lower res but truly compliant. Harder to interpret (pressure ≠ geometry).
- Strain gauges on the soft material itself: measures local deformation. Noisy but truly embedded.

See [[Soft grippers review 软体抓手]] for actuation choices; that note talks about gripper design broadly.

For our soft finger, I'm leaning toward either DIGIT or strain gauges, not GelSight (too rigid to embed). DIGIT gives us something closer to Lee et al.'s F/T signal (a compact, calibrated contact image). Strain gauges are lower-res but more "soft-friendly."

- [ ] Ask Marta to price DIGIT sensors and lead times
- [ ] Chat with Priya about embedding strain gauges in silicone

The fusion training approach from Lee et al. still applies: let the model learn to weight vision + tactile, without manual tuning.

## Open questions

1. **Temporal alignment.** Camera runs at 30 Hz, but gel dynamics (contact oscillation, settling) is 50-100 Hz. Do we need high-rate tactile and low-rate camera, or resample? Lee et al. didn't face this (F/T and camera both high-rate). See [[Tactile in the policy input#Ablation plan]] for early thoughts.

2. **Compliance vs. signal clarity.** A stiff mount gives clean tactile images but ruins gripper softness. How soft can we make it and still learn? Maybe start with DIGIT in a soft potting compound and measure SNR.

3. **Generalization to new objects.** Lee et al. tested on one peg size. We'll want soft grasping of varied shapes (soft balls, cloths, deformable objects). Does the fused model generalize without retraining?

4. **Model capacity.** Adding tactile is adding modality. Does a simple latent bottleneck (128 dims) saturate? Should we scale up? Or keep it small to force efficiency?

5. **Sim-to-real.** They trained on real data only. We'll want sim data too. How much does tactile realism matter? Simulation of soft contact geometry is hard.
