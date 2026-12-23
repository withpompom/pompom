---
id: ncy1rcpff4
status: active
project: Paper 2
---

# TD-MPC2 comparison

## What TD-MPC2 does

TD-MPC2 is a decoder-free latent world model trained end-to-end with MPC planning. The paper runs 80 tasks across DMControl, MetaWorld, and RLBENCH - impressive scale. The key selling point: no pixel decoder. Everything lives in a learned latent space (roughly 256-dim), and they plan directly in that space using MPPI (Model Predictive Path Integral control) sampling. Reward and consistency losses drive the dynamics, no reconstruction signal at all.

The model takes action history and proprioception, predicts latent dynamics, and the planner rolls out trajectories to optimize expected return. They claim this is more sample-efficient than pixel-reconstruction models and scales better. The latent stays compact and focused on task-relevant features because there's nowhere else to hide.

See [[TD-MPC2]] for the full reference notes.

## Differences from our model

We're currently using [[CEM planner settings]] with a learned decoder - we reconstruct pixels and use that as an auxiliary loss. This is more interpretable (I can watch what the model thinks it's seeing), but it's also more compute and risk of the decoder learning shortcuts.

The main differences:

| Aspect | Our setup | TD-MPC2 |
|--------|-----------|---------|
| Latent space | 128-dim, trained with decoder | 256-dim, decoder-free |
| Planning | CEM, 512 samples, 6 iterations | MPPI, closed-form solution |
| Loss | Reconstruction + reward + consistency | Reward + consistency only |
| Collapse risk | Medium (decoder regularizes) | Higher (needs careful tuning) |
| Interpretability | Good (can visualise reconstructions) | Poor (latent is opaque) |

Their decoder-free approach is cleaner conceptually. No wasted capacity on pixel-perfect reconstruction when we only care about task performance. But [[Decoder free training]] notes the collapse risk: if the latent doesn't learn meaningful structure, dynamics can go soft and planning fails.

TD-MPC2 handles this with careful entropy regularization and reward shaping, plus they train on 80 diverse tasks so the dynamics learn to be robust. We're starting with one gripper task family, so collapse is a real worry.

The planner difference matters too. MPPI is mathematically elegant (temperature-weighted path integral sampling), while our CEM is more brute-force but easier to tune. We've found that [[CEM planner settings]] work well: horizon 12 with 512 samples. Longer horizons (20+) actually hurt because uncertainty compounds.

Worth stealing from [[Dreamer notes]]: symlog predictions for rewards (handles large variance), free bits at 1.0 (stops latent from collapsing to zero information), and unimix categorical (smoother dynamics). I should check if TD-MPC2 uses similar tricks.

![[loss-curve.png]]

## Compute and effort

Running TD-MPC2 on our gripper would need:

- [x] Read the code carefully - it's open source, JAX-based
- [ ] Adapt for our observation space (gripper state + fingertip vision + proprioception)
- [ ] Retrain latent dynamics from scratch on our data
- [ ] Tune entropy + reward scaling (this is the fiddly bit)
- [ ] Compare against our current CEM baseline on success rate and sample efficiency
- [x] Check computational cost - MPPI sampling is theoretically cheaper than CEM if implemented well

Our decoder is trained and frozen. Throwing it away and retraining means ~2 weeks of experiments (assuming quick convergence, which is optimistic). If latent collapses, debugging is painful: you can't visualise what went wrong. With a decoder, at least you see bad reconstructions immediately.

Hardware-wise, MPPI should be faster at inference time because it has a closed-form update rule. Our CEM runs 6 iterations of elite refinement. But if we scale to longer horizons or more complex tasks, the planner time will dominate either way.

Effort estimate: 3-4 weeks if we're lucky, 6-8 if latent collapse bites us. And we lose interpretability until it's working.

## Plan

- [ ] Start [[TD-MPC2 reproduction log]] documenting the adaptation
- [ ] Get the reference TD-MPC2 running on one simple task (reacher?) to validate our environment wrapper
- [ ] Adapt observation encoder for gripper: camera crop + fingertip signals
- [ ] Train latent on our existing gripper rollouts, monitor for collapse
- [ ] Sweep entropy temperature (0.1 to 1.0, probably)
- [ ] Benchmark success rate vs current CEM baseline on 20+ seeds
- [ ] If promising, write it up; if collapse happens, stick with decoder + CEM

The gamble: cleaner latent dynamics and better scaling, versus interpretability and tuning risk. Worth trying because if it works, we can then talk about generalization to different gripper morphologies without retraining the decoder. But don't overcommit yet.

#research #research/world-models/latent
