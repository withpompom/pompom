---
id: 2yvx2jwrtn
tags:
  - idea
---

## What I see

Open-loop latent rollouts on the cloth-folding data start to drift badly around step 30. The reconstructions look plausible for the first dozen steps or so, then the gripper position starts to smear, cloth corners diverge, and by step 30 it's clearly hallucinating contact. This is longer than the [[Open-loop prediction horizon|open-loop prediction horizon]] we saw on pushing (around 12 steps), but something systematic is still breaking down.

The clips look like the model is losing track of where the gripper actually is relative to the cloth. The predictions don't look physically impossible, just incoherent with what should happen next.

## Hypotheses

Three main theories:

1. **Posterior collapse or under-representation**: The gripper pose might not be sufficiently constrained in the latent. The encoder sees the image but the pose is only implicit, so the decoder can shift it around to make the reconstruction loss happy without the dynamics learning a consistent forward model. Related to [[Why does rollout drift]].

2. **Mismatch between training and rollout**: We train on action-conditional next-frame prediction (one step at a time), but at test time we're feeding latent predictions back into themselves. This posterior-prior gap might compound worse over 30 steps than it does for pushing. See [[Imitation vs prediction#Where imitation wins]] - maybe this is a case where an imitative model would actually hold up longer.

3. **Cloth dynamics are just harder**: Cloth is under-actuated and high-dimensional. 30 steps is a long horizon. Maybe the model is doing fine and this is just the effective limit.

## Next experiments

- [ ] Try feeding ground-truth latents back through the dynamics for 30 steps - if this works, it's hypothesis 1 or 2
- [ ] Train a separate gripper pose predictor (from latent + action) and override the latent gripper position during rollout
- [ ] Compare open-loop rollout against closed-loop (feed in image frames) to quantify the posterior-prior gap
- [x] Check the reconstruction error separately on gripper vs cloth
- [ ] Sample multiple rollouts from the same initial latent to see if they diverge identically or differently #idea
