---
id: vmxrgxga6t
status: draft
project: Soft gripper
---

## Sensors

The gripper has 8 resistive tactile sensors embedded in the fingers - 4 per side. Right now they're just raw resistance values sampled at 100 Hz. Getting them into the world model is straightforward in principle: encode the tactile stream separately, fuse in the latent. But sensor drift is a real problem. The resistors drift over time, especially with temperature changes in the lab. Need to either normalize somehow or accept that the model will see different distributions across different collection days. Might try z-score normalisation per session but that feels hacky.

## Fusion options

Three options: (1) concatenate tactile encoding directly to the visual latent, (2) cross-attention fusion, (3) separate tactile stream with late fusion at the decoder. Option 1 is simplest. Option 2 might let the model learn to ignore tactile when it's unreliable. Option 3 keeps things modular, useful if we want to swap tactile encoders later or use the sim model.

Leaning towards option 1 for now - keep it simple, see if it helps at all. The tactile encoder can be tiny, just 2-3 layers. Want to try feeding contact events as auxiliary loss to prevent the latent from smoothing over grasp moments. Also relevant: thinking about tactile in diffusion policies.

#research/world-models/latent

## Data problem

We only have 40 minutes of real gripper data from [[Teleop data collection|teleop data collection]]. That's maybe 100-150 episodes. Not enough to train a proper tactile encoder and world model end-to-end. Should probably pre-train the tactile encoder on synthetic data, but we need [[Soft gripper sim model]] first and that's not done yet.

> [!warning]
> Drift + small dataset = model might just learn sensor noise. Could use data augmentation on the tactile channel (random noise, scaling) but that feels like papering over the real problem.

![[loss-curve.png]]

Wei's suggestion of camera-based sensing is interesting but adds complexity. Stick with resistive for now. Next steps: nail down the fusion architecture, write the encoder, get more data if possible. #idea

See also: [[Contact-aware latent]], [[Tactile in the policy input]], [[Wei tactile idea]]
