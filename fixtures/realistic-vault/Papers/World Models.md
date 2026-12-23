---
id: ha8nhkxfqs
authors: "Ha, Schmidhuber"
year: 2018
venue: NeurIPS
read: 2024-09-12
---

# World Models

## Summary

Ha & Schmidhuber's world model paper (2018) is the one everyone points to. The architecture is clean: VAE learns compressed pixel space, MDN-RNN predicts next latent given action, controller trained in that learned latent space (evolutionary strategy). Car racing benchmark shows it works - agent dreams trajectories and learns from them without needing real rollouts.

The dream idea: compress reality to a bottleneck, make predictions cheap and fast there, train a policy on imagined futures. It's elegant. #paper #research/world-models

The car does actually drive. Not complicated tracks, but real visuals, real physics (even if simplified). This was 2018 so felt genuinely novel. The paper is well-written, figures are clear.

## What I liked

The conceptual move is strong: if you can predict well in latent space, why not just train the policy there? Gets around sample efficiency problems. And the VAE isn't doing anything fancy - just compressing 64x64 pixels to 32D, MDN-RNN is standard (mixture of Gaussians for multimodality), controller is tiny (linear + tanh). That constraint forces the world model to learn the right abstractions.

The dream-vs-reality comparison is satisfying. They show learned trajectories in latent space look reasonable and the policy transfers. Makes you believe the model is capturing something real.

- [x] re-read the VAE section (derivation still solid)
- [x] check their controller loss function against ours

Also appreciated: they're honest about failure modes. Model dies on new tracks it hasn't seen. Epistemic uncertainty isn't really handled.

The scale is right for 2018. They know the limits. No overselling.

## Doubts

This is where it gets thorny for what we do.

Car racing is almost Markovian in latent space - next frame depends mostly on current latent state + action. Pixel changes are smooth, predictable. Friction, gravity, wheel dynamics, all continuous. The VAE needs a good latent but doesn't need to encode contact geometry.

Soft gripper grasping is contact-rich. Predicting what happens when you actually make contact with cloth, or when two fingers collide, needs to know object shape, surface properties, whether you've made contact yet. The VAE bottleneck at 32D feels dangerous. How much contact info fits?

They don't really test on anything with stochasticity. Car racing is pretty deterministic given the policy. Our gripper observations are noisier and contact makes things branch.

> [!warning]
> The dream training only works if latent-space rollouts are good predictors of real-world outcomes. For contact tasks this assumption breaks down fast.

Also: MDN-RNN is not a great model for long horizons (what they later fixed with [[PlaNet]] and then [[Dreamer v1]]). For 1000-step racing it might be OK but 50-step manipulation? Might work, but the error will compound.

The evolutionary strategy for controller training is interesting but not deep RL. It's simpler than policy gradient but also less flexible. I wonder if that matters for our setup.

- [ ] test VAE reconstruction on real gripper RGB - how much detail lost?

## Link to my work

This is basically the inspiration for [[世界模型是什么]]. We're trying to build something similar but for learned manipulation. The constraint we have: can we compress high-res gripper images (two cameras) to a latent where we can model gripper state + object state well enough that policy gradient works?

Our current pipeline is VAE (128D, trying to be bigger than Ha) + simple forward model (MLP, not RNN yet). No dreams yet - just training end-to-end on real data with behavioral cloning first, then RL.

The dream angle is tempting. If we could train 10,000 imagined grasps per real grasp, that's a huge win. But I'm skeptical the VAE will compress cloth dynamics.

Been reading [[Dreamer v1]] and [[DreamerV3]] which try to fix the scaling issues. They use latent dynamics differently - imagination is tighter to the policy gradient loop. Less "dream then train controller", more "dream in service of action selection".

## Questions for group meeting

- Has anyone tried world models on contact tasks before? What died first - the VAE or the dynamics model?
- For our gripper: should we just go end-to-end (two cameras, contact sensors, proprioception) or force the VAE bottleneck? I worry the bottleneck hides contact info we need.
- The paper uses 44,000 rollouts to train on. Our budget is 20,000. Is the dream approach still worth it or should we just use real data for RL?
- Cloth grasping is irreversible (once you pinch you can't undo it). Does this break the model's assumptions about state reversibility?

Sam asked me yesterday why I keep reading this paper if I don't think it works for our problem. Fair point. I think it's because the dream idea is so good I want it to work. Need to separate aesthetics from engineering.
