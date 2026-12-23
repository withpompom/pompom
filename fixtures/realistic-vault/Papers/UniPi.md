---
tags:
  - paper
  - research/world-models
authors: Du et al.
year: 2023
venue: NeurIPS
read: 2024-03-15
---

## Pipeline

The UniPi paper uses text to guide video generation, then uses an inverse dynamics model to extract actions. So the flow is: language instruction → generated video sequence → invert to get action labels. They're treating the video generator (trained on internet data) as a learned world model that can simulate forward, and then working backwards to find the actions that would produce the desired trajectory.

It's conceptually neat. The video generator learns visual patterns from huge amounts of unlabelled data, which is cheaper than collecting robot trajectories. Then you don't need explicit reward labels - the inverse model just learns "what actions would cause this change in pixels". Sits somewhere between [[Visual Foresight]] (which uses video prediction for planning) and [[Genie]] (which learns actions from video without labels), but with text as the interface.

## Inverse dynamics trick

The inverse dynamics part is where the work actually happens for control. They train a separate model to predict actions from consecutive frames, which is genuinely simpler than trying to do planning in latent space. The generated video gives you the trajectory shape you want in pixel space, and then you just need to invert it. I can see why this appeals - video generation is getting very good, and inversion is straightforward once you have the trajectory.

> [!warning]
> But this assumes the generated video's dynamics are actually consistent with how the world works.

## Doubts about physics

Here's my concern: just because a video *looks* plausible doesn't mean it obeys the physics. Sora and similar models are trained to predict visual continuity, not to respect constraints like rigidity, momentum, or friction. A soft gripper deforming while grasping an object should follow mechanics - the elastic energy, contact forces, the whole thing. But a video model trained on YouTube will just predict "next frame looks smooth" without caring.

I wrote up the related issue over at [[Is Sora a world model|is Sora a world]]. The paper doesn't really grapple with this. They test on tasks that might be forgiving of small physical inconsistencies, but I'd want to see it actually controlling our gripper pushing something - where you actually need the forces to work out. Otherwise it's a smart data efficiency trick, not a learned dynamics model.
