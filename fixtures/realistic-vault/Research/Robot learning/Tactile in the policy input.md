---
tags:
  - research
  - research/robot-learning
---

Trying tactile in the policy input now rather than just the world model. The gripper fingers have enough data logged - pressure, deformation, contact - that it might help condition the action sequence directly.

## Options for encoding

The pressure and deformation readings are continuous signals. Could just concatenate them into a vector like the images, but that's wasteful. More sensible to use a small MLP encoder to compress them before passing to the diffusion backbone. Or a simple linear projection if the signals are already normalised. The tricky part is deciding when to sample: do I encode once per timestep, or less frequently? If I'm lazy I could just duplicate the tactile frame to match the image rate and treat it as another modality, though that feels wrong.

[[Wei tactile idea|wei tactile idea]] is tempting but impractical for now - doubling finger size isn't an option until we're sure the concept works.

## Rate mismatch

Camera is 30 Hz, but the pneumatic pressure sensor logs at 50 Hz. Not a massive difference but it matters. I can either downsample the tactile to 30 Hz (lose information) or upsample the images (interpolation is hacky). Probably downsample and just accept the loss. The real issue is that [[Diffusion policy basics]] assumes synchronised observations - I'm denoising action sequences conditioned on the full observation. If tactile lags or misaligns with vision, the policy might learn spurious correlations.

Small sanity check: log both streams with tight timestamps and verify the skew is actually small enough to ignore.

## Ablation plan

Run three versions:
1. Baseline: images only (the current model).
2. Tactile concatenated to the image embedding.
3. Tactile through a separate 2-layer MLP encoder, fused with the image features at the bottleneck.

Compare performance on a held-out test set. If (3) is noticeably better than (2), then the encoder matters. If both are worse than (1), then I've wasted time and should focus on [[Tactile in the world model]] instead.

Also need to check [[Soft gripper data idea#Risks]] - if the sensor drift is as bad as I suspect, this whole thing falls apart.
