---
status: draft
project: Soft gripper
---

## Why label contacts

The world model smooths over contact events. When the gripper makes or breaks contact, something discrete happens in the world, but the latent state just interpolates through it. We need ground truth contact labels so we can probe the latent against actual grasp moments and see how much information is already there. This feeds into [[Contact-aware latent]] - if we know when contacts really happen, we can train an auxiliary head to predict them and force the model to preserve that signal.

Also need the labels to validate whether the sim2real gap on contact is as bad as it looks. [[Soft gripper sim data]] has 40k clean transitions from MuJoCo but the real gripper recordings are noisier and the finger dynamics are different.

## Labelling scheme

Contact onset: frame where normal force from gripper finger first exceeds ~0.1 N (or optical sensor goes high if we're using that). Mark the exact frame.

Contact release: frame where force drops below threshold again.

We're only labelling the 12 episodes where we have force/torque data from the ATI sensor. Marta said she can take 8 of them - I'll do 4 since I filmed them and know what's happening. Each episode is maybe 60-120 frames, so ~1000 frames to label total if we're careful.

Format: CSV with episode ID, frame number, event type (onset/release), object ID, confidence (some grasps are ambiguous).

- [x] Finalise threshold with Marta
- [ ] Label my 4 episodes
- [ ] Marta labels 8, send by end of month
- [ ] Merge and check consistency
- [ ] Test auxiliary loss on model

## To do

Talk to Priya about how to weight the contact prediction head - don't want it dominating the reconstruction loss. Also need to think about whether we label mid-slip as a separate state or just onset/release. #research/world-models/latent #todo

Check if Wei's new gripper videos have the sensor data recorded properly. If not, those don't go in this round.
