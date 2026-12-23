---
id: a4ve5w967p
tags:
  - paper
  - research/world-models
authors: Kaiser et al.
year: 2019
venue: ICLR 2020
read: 2024-12-17
---

# SimPLe

## Summary

Model-based RL on Atari using only 100k environment steps. The core idea is straightforward: train a video prediction model on initial random rollouts, then use it to imagine trajectories for planning or policy learning. The model itself is a simple convolutional architecture that predicts future frames given past frames and actions. Yes, the predictions get blurry after a few steps - but that blur doesn't seem to kill performance on many Atari games.

What struck me reading this: they're not trying to build a perfect world model. They're just asking how much you can do with something good enough. The video predictions are visibly degraded, especially at longer horizons, yet the agent still learns decent policies. Practical rather than ambitious about fidelity.

## Results

Gets reasonable scores on Atari with minimal environment interaction. Not state-of-the-art, but respectable given the constraint. Some games work better than others - unsurprising given that blur matters more when precision matters. The comparison to model-free baselines shows you do save sample efficiency, which was the whole point.

## Why it matters

This is foundational for later work. [[DreamerV2]] and [[IRIS]] both sit on similar ground: they train world models then plan or learn in imagination. SimPLe showed it was possible at all with video predictions, even blurry ones. That changed the conversation about whether video prediction needed to be photorealistic.

Also relevant to my own thinking about learned models for manipulation. SimPLe works on Atari because pixel errors in the background don't break control. But our soft gripper? The gripper itself and contact dynamics are precisely what matter. Blurriness there is fatal. So the question becomes: can you build a world model sharp where it counts, sloppy elsewhere? Or do you need [[World Models]] style latent spaces where the bottleneck is deliberate compression rather than motion blur? Still figuring this out.
