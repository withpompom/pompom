---
tags:
  - paper
  - research/world-models
authors: "Finn, Levine"
year: 2017
venue: ICRA
read: 2024-07-08
---

## Summary

Eigen et al. 2016 on learning dynamics models from video for model predictive control without any reward signal. They train a convolutional encoder-decoder on video sequences to predict future frames, then use this learned model to plan pushing motions on a tabletop, just shooting for states that look reasonable, not optimizing any explicit objective. The core idea is simple: if you can predict what the world will look like after your action, you can search over actions to find ones leading to desired visual states.

## Why it was important

It's one of the clearest early demonstrations that you don't need rewards or labels to get a robot to do useful manipulation. Just learn the forward model from unlabeled video, use it for planning. Conceptually clean. Also, it actually works on real robots pushing objects around, which in 2016 was less obvious than it sounds now.

Related to [[World Models]] in spirit, both betting on learned visual dynamics, but this one stays grounded in real contact tasks rather than the dream-training setup.

## Limits

Video prediction alone is a weak signal. The model can look plausible while being dynamically wrong in ways that matter for control. Compounding errors kill long-horizon planning. They need relatively short time horizons and close initialization to goal states. Also, the learned model is specific to one setup; generalization is rough. And the assumption that "visually reasonable" states are actually reachable or useful isn't always true.

Relates to my skepticism about [[Is Sora a world model]], realistic video synthesis ≠ accurate control model.

## Priya's version

Priya is trying something similar but with self-supervised learning from interaction, more recent architectures (diffusion models for the video prior), and she's being more careful about what it means to plan in visual space. She's also working with the soft gripper, which has its own mess. The core insight, use video prediction for control, is the same, but the execution is more refined. Still, I think she'll hit the same ceiling unless she grounds the visual model with actual task structure.
