---
id: jqzcwrdzhj
tags:
  - inbox
---

# 组会 idea dump

## Ideas

Been thinking about a different angle for the world model. Instead of just predicting pixel space, what if we commit harder to learning a tactile latent space? We have the pressure sensor arrays on the fingers - they're noisy but they're real data. The idea is: train the model to predict tactile + visual jointly, and weight tactile more heavily when the gripper is in contact. Could give us better signals for manipulation tasks where vision fails (occluded by the hand, cluttered bin picking, etc).

Rough sketch: encode RGB + depth + tactile pressure into a single latent $z_t$, then predict $z_{t+1}$ given actions. The decoder reconstructs all three modalities. Contact detection from the pressure sensors could act as a weighting term in the loss.

这个想法不太新，但我们的advantage是实际有tactile hardware。Probably need to look at what the sim people have done - there's work on tactile sim in IsaacSim but not sure if anyone's trained world models on it properly.

- [x] Check IsaacSim tactile sensor docs
- [ ] Ask 小雨 if she's seen tactile world model papers recently

Also: [[Dreamer v3 notes]] mentions the fixed hyperparameters across different tasks - maybe that's worth trying once we have a baseline. Could save a lot of tuning.

## 软体手指

The soft finger prototype is closer to working but the control is still... awkward. We're stuck between two regimes: pneumatic is faster and stronger but harder to control precisely; tendon-driven is smoother but slow. I wrote up [[Pneumatic vs tendon actuation]] last week trying to settle this, and the conclusion was basically: we should try tendon for now because we have more control over the model dynamics, which matters for learning.

But here's the thing - the simulation doesn't match reality at all. In sim the finger bends smoothly, in reality we get jerky motion and the silicone is stiffer than we thought. Measured the material properties again last week: $E \approx 2.1$ MPa, which is higher than the datasheet claimed. That explains some of it.

Tom做了一个soft body simulation using Nvidia's Flex在Isaac Gym里，效果还行，但和真实硬件的gap太大了。有个想法是不是可以在sim里学一个dynamics correction model，但这可能是舍近求远。

- [ ] Retest material properties with the new batch of silicone
- [ ] Check if Tom's sim can export contact normals properly

Also need to settle the finger design: should we go with the current 3-chamber design or try the 4-chamber variant Wei suggested? The 4-chamber version would give us better bending control but harder to fabricate and the silicone mold gets complicated. Probably stick with 3-chamber for now, iterate on fabrication.

## Sim-to-real

The gap is real and it's annoying. We train in sim, transfer to real gripper, and immediately the policy fails because the finger dynamics are completely different. The world model sees smoothly varying states in sim but jerky, unpredictable motion on the real hardware.

> [!warning]
> The current sim uses rigid contact and doesn't model material damping properly. This is *not* a small problem for soft manipulation.

Two angles on this:

1. Better sim: actually model the silicone properly. This means finite element simulation, which is slow, and we'd need to calibrate the material model anyway. Might not be worth it.

2. Robustness in training: add noise and dynamics randomization during training so the learned model is less sensitive to modeling errors. Standard domain randomization, really, but we should be aggressive with it - randomize friction, finger stiffness, control delays, everything.

I'm leaning towards (2) but need to read more on what other groups have done. [[Priya sync]] - she mentioned she'd looked at some meta-learning papers on sim-to-real, should ask her for pointers.

One cheap test: use the old gripper hardware (the first parallel jaw one from two years ago) and see if a policy trained in sim transfers at all to real. It's simpler than the soft fingers so should be easier to model, and if transfer fails there too, we know it's not a soft-gripper-specific problem.

- [ ] Set up the old gripper test rig
- [ ] Write a simple sim environment for the parallel jaw
- [ ] Train a manipulation policy (reaching task) in sim

这样的话我们可以分离问题：是sim太差了，还是我们的training procedure有问题。如果even简单的刚性gripper都transfer不了，那就是方法问题。

## 下一步

Before the group meeting on Thursday, need to:

- [ ] Prepare slides: tactile world model idea + preliminary data
- [ ] Finish the soft finger material testing
- [ ] Sync with [[Priya sync]] on the eval script (she found a bug last week)
- [ ] Ask Dr Okafor about compute allocation for experiments - we're going to need GPU time if we're training multiple policies

Also should probably sketch out a simple baseline: just train Dreamer on sim without any tactile input, measure how badly it fails on real hardware, use that as a comparison point for the tactile version.

Sam's been asking when I'll have time to properly teach him some tea ceremony stuff. Should probably block out an afternoon this weekend. 茶 is a good break from thinking about grippers anyway.
