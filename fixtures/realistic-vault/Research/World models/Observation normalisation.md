---
tags:
  - research/world-models
---

# Observation normalisation

Per-channel mean and std must be computed from the training split only - found a leak in the earlier pipeline where we were using the full dataset. This was caught after some results looked too good to be true. See [[Normalisation bug|normalisation bug]] for the fixed snippet.

When loading validation/test data, apply the stats computed from training. Simple but easy to mess up.
