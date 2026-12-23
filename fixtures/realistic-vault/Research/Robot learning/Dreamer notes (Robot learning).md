---
tags:
  - research/robot-learning
---

## RSSM in plain words

The Recurrent State Space Model is just a learned Markov chain in latent space. You encode observations (images, proprioception) into a compact state $z_t$, then the core recurrent cell predicts the next state $z_{t+1}$ from $z_t$ and an action $a_t$. The trick is that you don't need pixel-perfect reconstruction, just enough signal in the latent space to support control. Train it with reconstruction loss on images and rewards. See [[World model reading list#Video prediction]] for the foundational papers.

The state becomes a bottleneck: all the information your agent sees flows through it, which forces the model to learn what matters. In principle, contact forces, object compliance, surface friction, everything compresses into latent dimensions that predict future pixel changes and reward.

## Learning in imagination

Once the RSSM is trained, you have a differentiable world model. You can imagine trajectories: roll forward $z_0 \to z_1 \to z_2 \to \ldots \to z_H$ using your learned dynamics, sample actions from a policy, compute predicted rewards, and backprop through the entire imagined rollout to improve actor and critic. No real robot interaction in the loop. It's cheap.

$$\mathcal{L}_\text{actor} = -\mathbb{E}_{z \sim \text{RSSM}} [\text{critic}(z) + \lambda \, H(\pi)]$$

The [[Dreamer notes]] implementation uses symlog reward prediction and free bits to keep the information bottleneck from collapsing. [[DreamerV3#Tricks that matter]] collects these into a single hyperparameter set that somehow works across Atari, Minecraft, and vision control. Worth stealing.

## Why contact is hard

Soft grippers and dexterous manipulation are contact-rich. The dynamics are stiff: tiny changes in grip pressure, finger angle, surface compliance produce sudden jumps in state, stick-slip, buckling, load redistribution. Your RSSM latent bottleneck has to capture millimetre-scale geometry and material properties. Video prediction alone doesn't constrain it.

Also, contacts create hard discontinuities in the dynamics. Predicting when contact breaks or initiates is nearly binary; learned smooth latent models hate that. And you can't always see contact from images, you need tactile or force feedback, which adds modalities the original [[World model reading list#Video prediction]] work didn't emphasize.

Our soft gripper is a test: if Dreamer's imagination can work for contact-rich pick-and-place, maybe the approach scales beyond manipulation in empty space.

#research/robot-learning
