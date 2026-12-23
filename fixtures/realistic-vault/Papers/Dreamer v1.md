---
id: ewywpn2gtr
authors: Hafner et al.
year: 2020
venue: ICLR
read: 2024-09-20
---

# Dreamer v1

## Summary

Hafner et al.'s core idea: learn a latent world model $p_\theta(s_{t+1}|s_t, a_t)$ from pixels, then backprop the policy gradient through imagined trajectories in latent space. So you don't plan with CEM anymore like [[PlaNet]] did - instead you differentially optimize actions directly in the dream. The model has three pieces: encoder (pixels to latent), dynamics (latent transition), decoder (reconstruct pixels). They train the dynamics on KL loss, then use it to imagine rolls and compute actor-critic losses over those imagined states.

关键是 imagination 这个词。这里不是说随便 fantasy，而是说用学会的 learned dynamics model 生成一个 trajectory，然后这个 trajectory 虽然是虚拟的（imagined），但是你可以对它反向传播梯度。So you're doing RL but the environment is your own learned model, which is cheating a bit but also the whole point - you get infinite interaction for the cost of a forward pass.

Used it on Atari. Decent results. The paper is well-written and the method feels cleaner than [[PlaNet]]'s planning because it's just end-to-end differentiable. #paper #research/world-models

## 和 PlaNet 的区别

PlaNet 用 CEM 搜索 in latent space. Dreamer v1 用 backprop through the imagined trajectory instead. That's actually a big deal - CEM is model-free optimization over actions, whereas Dreamer is model-based in the sense that the gradient flows back through the learned dynamics. More sample efficient, theoretically. Less search overhead.

PlaNet had the encoder, decoder, dynamics, and a CEM planner sitting on top. Dreamer threw away the planner and put an actor-critic inside the dream instead. Tighter integration.

## Doubts

Why did they wait until v3 ([[DreamerV3]]) to actually make this work well on harder domains? v1 was Atari only. There's something about credit assignment in latent space that breaks down.

Also the whole thing assumes your learned model is good enough. On contact-rich tasks like our gripper, the model uncertainty is huge early on. Are you really learning useful gradients when your imagination is garbage? [[World Models]] had the same problem, which is why I worry.

Also curious if this would even run on our gripper dataset. [[Dreamer notes]] talks about the compute.
