---
tags:
  - research/world-models/latent
---

# Reward head is lazy

Noticed the reward head on the grasp model is just outputting mean everywhere - basically giving up on sparse rewards. Loss plateaued around [[2026-06-06]] when we switched datasets. Try reweighting positives more aggressively, maybe 10:1 or 20:1. Also need to check if the input features are actually informative or if it's a feature extraction problem upstream.

![[loss-curve.png]]

Tom should test this before we waste more compute on the full pipeline.
