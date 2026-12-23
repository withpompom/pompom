---
id: m805d09hjp
tags:
  - paper
  - research/world-models
authors: NVIDIA
year: 2025
venue: arXiv
read: 2025-02-09
---

## Summary

NVIDIA dropped Cosmos last month. Two models: diffusion-based 和一个 autoregressive transformer. Trained on absolutely massive video datasets - they're claiming billions of frames of synthetic + real video. The pitch is foundation models for physical AI, basically world models that can do long-horizon prediction for robotics.

Looked through the technical report. Architecture is reasonably clean, uses latent diffusion for the diffusion model, standard transformer stuff for the autoregressive version. They show rollouts on robot manipulation, some vehicle control. Looks smooth, colours are right, object permanence mostly works.

> "Foundation models for physical AI require diverse, large-scale, physically consistent video data"

是的，sure. But I'm not convinced they've solved contact physics.

## 数据 pipeline

数据量确实 insane. They used something like 1.7 billion video clips - mix of internet video, simulation (Omniverse, I think), 和一些 real robot footage. Filtered for resolution, removed duplicates, 做了basic consistency checks. 

The latent encoding is trained separately on masked reconstruction, similar to what people did with video VAEs before. Then they just train diffusion in latent space, 很标准. Autoregressive model is even more standard - predict next tokens with a transformer, cross-entropy loss.

Question is: how much of this data is actually physically valid? Internet video has weird physics all the time. Slow-mo, effects, people breaking things. They claim filtering但是 I'd want to see the actual distribution of contact events they kept.

## 我的怀疑

Contact is hard. Really hard. You need accurate friction, normal forces, material properties. Diffusion models are great at interpolation 和 inpainting，but contact is discrete, sensitive. A 1% error in contact normal becomes a completely wrong trajectory after 10 frames.

They show gripper videos 但是 mostly smooth grasping, no complex collisions. What about drop test? Pushing something at an angle? I want to see failure cases.

Also: [[Is Sora a world model]] - same concern. Beautiful video is not the same as usable dynamics model. [[Genie]] got around this partly because it doesn't need physics, just playability. [[DIAMOND]] at least was honest about working on Atari, constrained domain.

## Use for robotics

Honestly, could be useful as initialization. Fine-tune on our gripper videos, probably better than random weights. Could help with data efficiency if we're doing some kind of auxiliary task.

But for actual contact-rich manipulation? Need to test first. 很skeptical.
