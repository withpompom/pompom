---
id: jnmax8sa6v
tags:
  - work/meeting
  - work
date: 2026-06-08
attendees: [Qiao Lin, Tom]
---

# 2026-06-08 Tom rollout drift

## Observation

Tom's learned world model rollouts diverge badly after ~12 steps. The gripper position and object state start plausible but then compound error makes the predictions useless by step 15-20. We looked at his recent runs on the 50 validation pushing episodes from [[2026-03-09 Project sync eval plan]]. One-step predictions are good ($\text{MSE} \approx 0.008$) but by step 10 the error is already visible and at 15 steps the rollouts are garbage.

The model itself seems fine on individual transitions. But this is the classic error compounding problem: small one-step errors feed into the next step as input, which magnifies the error, and so on. After $n$ steps with mean per-step error $\epsilon$, the accumulated error scales roughly as $O(n\epsilon)$ or worse depending on the dynamics.

## Error model

Discussed whether the problem is actually in the model or in how we're training it. Tom was worried we're overfitting to one-step accuracy and losing the ability to stay on-manifold over longer horizons. Dr Okafor pointed out that we're training with one-step supervised loss, so the model never learns to correct its own drift during training - it has no incentive to be robust to its own errors.

Also: our validation episodes have fairly smooth pushing. The model might just be brittle to the kinds of state distributions it sees in open-loop rollout, which are different from the training data distribution.

## What to try

- [x] Check if one-step loss is actually the bottleneck - look at model predictions on trajectories where we feed back true state vs. predictions
- [ ] Try multi-step rollout loss (teacher forcing up to $k$ steps, then open-loop). Start with $k=3$ or $k=5$
- [ ] Consider [[2026-06-10 Reading group latent dynamics]] - the latent space approach might give us better generalization. Tom was skeptical but worth revisiting
- [ ] Add auxiliary loss that penalizes deviation from training state distribution during rollout
- [ ] Check the actual per-step error curve. Is it linear, quadratic?

Need to schedule follow-up with Tom next week. If multi-step loss helps, we should rebuild the validation pipeline to measure 20-step rollout properly.
