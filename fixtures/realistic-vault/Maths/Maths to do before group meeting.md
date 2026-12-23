## Must do

- [x] Redo [[ELBO]] derivation from scratch. I keep mixing up the order of steps and it's sloppy. Start from log p(x), Jensen inequality first, then show the gap equals KL(q || p_true). Reconstruct the split into reconstruction + KL terms. This is core to everything we're doing.
- [ ] Work through [[Kalman filter]] predict-update cycle. The gain equation still feels magical to me. Need to internalise why it's a ratio of uncertainties, not just memorise it. Do the 1D toy example with actual numbers so it clicks.
- [ ] Revisit the SO(3) log map. Started reading more on [[Lie groups for rotations]] last week but didn't finish. The exp and log maps keep confusing me, especially the relationship between skew-symmetric matrices in so(3) and actual rotations. Why does the small-angle approximation live in the tangent space? Get this clear before Thursday.
- [ ] **Do not forget: fill in Marta's consumables form.** She reminded me again yesterday. [[2026-03-24 Marta budget]] says we've only got about £800 left through July. I was planning more silicone test batches for the gripper redesign but I need to request approval first. Can't just order.

#maths

## If time

- [ ] Clean up my notes on the world model loss. There's still some slop in how I'm handling the latent dynamics term.
- [ ] Look at Wei's draft on contact prediction. Haven't reviewed it yet.
- [ ] Prepare [[Group meeting questions]]: (1) seed variance on the pushing task - results are inconsistent, (2) GPU hours - who has spare cycles, (3) should we drop the reward head and just use kinematic loss.
