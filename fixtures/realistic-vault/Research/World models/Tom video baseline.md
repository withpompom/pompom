---
id: qyvrdvrg82
tags:
  - research/world-models
---

# Tom video baseline

PSNR 24.1 on held-out set but he's not conditioning on actions at all - need to flag this before he goes further. Check the conditioning path in [[Action-conditioned video prediction]]. Also relates to the [[2026-06-08 Tom rollout drift|tom rollout drift]] issue; if the model ignores actions it'll definitely drift. Ask him to verify the loss is actually backpropagating through the action branch.
