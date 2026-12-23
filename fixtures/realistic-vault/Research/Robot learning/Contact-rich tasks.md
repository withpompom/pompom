---
id: yz9ac6pb8r
tags:
  - research/robot-learning
---

## What makes contact hard

Vision alone fails hard on insertion and wiping because the contact happens at the gripper-object boundary, which cameras see as occlusion or blurring. The policy learns to smooth over these moments because the visual signal drops out exactly when it matters most. Tom's insertion runs show this clearly - the model gets the approach right but then commits to some average trajectory instead of feeling its way in. Wiping is worse: the contact state changes continuously and you need to know pressure and slip to avoid tearing the cloth or losing grip.

The soft gripper makes this worse and better. Worse because the contact geometry is ambiguous from outside - you can't tell if all five pads are touching or just two. Better because if we instrument the pads with pressure sensors, we get a direct signal of what's actually happening at contact.

## Signals we could use

Force feedback at the wrist tells you gross things - total load, directions - but not local contact state. What we need is per-pad pressure or strain. Even crude: which pads are active, how hard. This could go straight into [[Tactile in the policy input]] as additional input channels, though the sampling rate mismatch with vision is annoying.

The other angle: learn a [[Contact-aware latent]] that predicts when contact happens from the image features before it's visible. If the latent has to predict contact moments as an auxiliary task, it might learn to encode the subtle visual cues that precede touch.

Longer term, this feeds into [[Grant idea world model for soft grasp]] - if we model how the soft pads deform under load, we could plan grasps of fragile objects by simulating the contact dynamics. But that's a bigger project.

## Next step

Run a simple insertion task with just the wrist F/T sensor logged, no policy changes yet. See if the contact signature is clean enough to be useful. If yes, then start thinking about sensor fusion in the policy.
