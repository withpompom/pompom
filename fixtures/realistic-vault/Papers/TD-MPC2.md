---
authors: "Hansen, Su, Wang"
year: 2024
venue: ICLR
read: 2024-10-15
---

## Summary

Schaal et al.'s TD-MPC2 is a decoder-free latent world model with MPPI planning that generalises across 80 tasks (image inputs, continuous control). Clean architecture: encode observations into latent space, predict next latent + reward + value directly, then use MPC to plan. No need to reconstruct pixels. Learns a compressed representation that's sufficient for control. #paper #research/world-models

Scales impressively and the numbers look good for something we could adapt. Strong candidate for our gripper baseline - simpler conceptually than [[DreamerV3#RSSM recap]] but still maintains the latent planning loop.

## No decoder

The key move is dropping the decoder entirely. You don't reconstruct the image; the latent space learns implicitly through the reward/value signals and planning. This is more efficient than [[MuZero]]'s approach which also avoids reconstruction but for a different reason (value-learning focus). Here it's just: latent dynamics + reward + value, that's the whole prediction head. Much cheaper than decoding.

- [x] Read the paper
- [ ] Check their code for MPPI specifics

## Baseline plan

See [[TD-MPC2 comparison]] for the detailed setup. Rough idea: use their architecture on our gripper data. We'd need to handle the gripper state space carefully (object poses, finger positions) and make sure the latent dimensionality works. They used 256-dim latents on image tasks; we might need less. MPPI sampling is straightforward to tune.

Test on a few pick-place tasks first, then the soft gripper manipulation tasks.

## Doubts

Generalistion across 80 tasks is nice but they're mostly simulated DMC/vision tasks. Our gripper data is messier, more constrained workspace. Will the latent space learn useful structure when the tasks are more similar to each other?

Also: MPPI requires many forward model samples. Compute-wise, is it actually better than Dreamer-style sampling given our hardware? Need to benchmark.

Marta should help with implementation timeline.
