---
id: wbarfbvzmq
authors: Baker et al.
year: 2022
venue: NeurIPS
read: 2024-11-09
---

# VPT

## Summary

OpenAI's Video PreTraining paper #paper. The core idea: use an inverse dynamics model to label unlabelled video frames with actions, then use those pseudo-labels to train a behavior cloning policy. They applied this to Minecraft videos scraped from YouTube - massive amounts of free data. The inverse dynamics model learns "what action must have happened between frame t and t+1", which is a self-supervised task that doesn't need ground truth labels.

Works surprisingly well. Their policy can do complex things like mine diamonds, craft tools, build structures. Scales with data volume in a way supervised learning doesn't.

- [x] Read the paper properly
- [ ] Think about whether this applies to our gripper work

## Inverse dynamics

The inverse dynamics model is trained on raw video frames only. Given two consecutive frames, predict the action. This is unsupervised in the sense that no human labels the actions - you just need temporal video. Once the inverse model is decent, you run it over your entire video corpus and generate action labels for every frame pair. Then standard behavior cloning: state to action, supervised learning.

The clever bit is that the inverse model implicitly learns what's "controllable" in the environment. Lighting changes, camera artifacts, physics that are deterministic - the model learns these don't matter for predicting action. It focuses on the player's hand, the block changes, tool use.

There's a bootstrap problem of course - the first inverse dynamics model is trained on random frames, so it's noisy. But apparently enough signal exists even in noisy pseudo-labels to bootstrap.

## Could we label our lab videos

Thinking about our soft gripper videos. We have hundreds of hours of manipulation footage, unlabelled. Could we do the same thing?

Inverse dynamics on our videos would need to predict gripper commands (finger pressures, orientation angles) from consecutive RGB frames. Theoretically yes. Practically: our gripper has much higher-dimensional action space than discrete Minecraft movements. Continuous control. Might be harder to learn the inverse model.

Also we'd need to make sure the inverse model isn't just learning camera artifacts and shadows. Our lab lighting is inconsistent.

Compare to [[DreamerV3]] which learns a world model instead - different approach, they handle Minecraft well. Or [[Genie]] which is 很酷 but doesn't model physics directly.

- [ ] Could we train an inverse dynamics baseline on our gripper data?
- [ ] Check what resolution/framerate we'd need
