---
id: 6rf7d0v0wq
tags:
  - research
  - research/sim2real
---

## Where the gap comes from

The policy trains fine in sim on the Franka arm with our gripper. Approach success rate sits around 88% across 500 test trajectories. Then we deploy to the real arm and it drops to 62% in the first session. The pattern is clear: we're getting a lot of grasp failures, some oscillation in the approach phase, and intermittent "stuck" states where the gripper jitters without closing. 

Most of it comes down to three things. Friction is way different. Sim uses a very generic coefficient; the real gripper pads have a texture that catches sooner. Latency matters more than I expected - there's measurable delay in the real loop that doesn't exist in our simulation. And camera noise, especially depth noise from the camera at certain angles, makes the gripper miss small objects or misalign on approach.

There's also the world model issue. Our learned dynamics model was trained mostly in sim, so when it tries to predict what the gripper will do in the real world it's operating outside its training distribution. That's a separate problem, though I've written it up at [[Sim to real gap for the world model]].

## Our numbers

I ran 20 trials per condition to get rough estimates. This is small but enough to spot the signal.

| Condition | Success rate | Avg approach time (s) | Oscillation? |
|-----------|---------------|-----------------------|--------------|
| Sim baseline | 88% | 2.1 | None |
| Real arm, as-is | 62% | 2.8 | Yes, frequent |
| Real arm + tighter friction bounds | 71% | 2.5 | Yes, reduced |
| Real arm + softer gains (Kp -20%) | 68% | 3.1 | Yes, much reduced |

The oscillation is the gripper overshooting the desired position by a few mm, then correcting, then overshooting again. I watched slow-mo video and it correlates with [[Control loop latency]] - the 140 ms end-to-end latency means the controller sees an outdated state and over-corrects. Sim has effectively zero latency.

Depth noise is harder to quantify but real. On 5 out of 20 real trials the gripper aligned correctly but the actual grasp failed because the depth image was noisy near the object boundary, so the gripper position estimate was off by 15-20 mm. See [[Real robot failure log]] for the full list.

Friction: I tuned the sim friction coefficient upward and re-trained. That got us from 62% to 71%, which is something, but the gains plateau. The real gripper pads aren't uniform either - there's directionality in how they grip depending on approach angle.

## What I tried

- [ ] Collecting real robot data to retrain the policy (only partially done - need more diverse grasps)
- [x] Increasing friction coefficient in sim from 0.5 to 0.8
- [x] Running [[Domain randomisation]] over a wider range of friction (0.3-1.2) 
- [x] Reducing controller gains in real deployment (Kp, Kd)
- [x] Filtering depth images with a bilateral filter before passing to the policy
- [ ] Retraining on mixed real and sim data

The domain randomisation helped a bit but made the policy more conservative - it started doing slower, safer approaches that worked but weren't optimal. That's the classic trade-off: wider randomisation range covers more of the real world but the policy learns a more risk-averse strategy.

Gain reduction definitely reduced oscillation, but at the cost of longer approach times and a few failures where the gripper was too timid. Depth filtering helped with noise-induced failures; I saw one fewer failure in the second batch of 20 trials.

## What I will try next

The bottleneck is that I trained the policy almost entirely in sim. I need to collect more real robot data and either retrain or use it for fine-tuning. That's going to take time but it's the only way forward.

- [ ] Collect 50 real grasps (diverse objects, poses) with ground-truth labels
- [ ] Fine-tune policy on real data (warm start from sim-trained weights)
- [ ] Measure latency end-to-end again with the new hardware setup - maybe we can reduce it
- [ ] Profile the depth camera in more detail (noise model, any systematic bias)
- [ ] Consider learning a sim-to-real correction network that adjusts the policy output

I should also ask Dr Okafor about whether we can run a more systematic domain randomisation sweep. The ranges matter a lot and right now I'm tuning them by hand. Wei might have ideas too - he's been working on something similar at his lab in Beijing.

The world model is going to need separate attention. Can't ignore that anymore.
