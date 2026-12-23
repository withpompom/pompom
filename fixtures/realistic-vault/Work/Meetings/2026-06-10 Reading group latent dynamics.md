---
tags:
  - work/meeting
  - work/reading
date: 2026-06-10
attendees: [Qiao, Priya, Tom, Wei]
---

## Paper

Led the reading group on latent dynamics for contact-rich tasks today. The paper uses learned world models in latent space to predict state evolution during manipulation - similar direction to [[2026-04-22 Reading group JEPA]] but more focused on tactile feedback and deformation. Tom raised good points throughout, which helped push the discussion properly.

The core idea: learn a latent representation $z_t$ and train a dynamics model $z_{t+1} = f(z_t, a_t)$. Much cleaner than pixel space, especially when objects deform (soft gripper work, this matters to us directly).

## Loss function

Worked through my own derivation of the one-step prediction loss. Standard approach:

$$\mathcal{L} = \mathbb{E}_{(z_t, a_t, z_{t+1})} \left[ \| z_{t+1} - f(z_t, a_t) \|^2 \right]$$

But the encoder is also being trained, so you're minimizing reconstruction error end-to-end. Wrote out the full backprop path - encoder gradients, dynamics gradients, all coupled. It's cleaner when the representation learning and prediction are joint, though adds complexity.

- [x] derive the loss properly
- [ ] check if Wei's read the appendix on regularisation

## Compounding error

Tom's objection is the real problem here: one-step prediction loss doesn't guarantee multi-step stability. Train on $(z_t, a_t) \to z_{t+1}$, but at test time you're doing $z_t \to z_{t+1} \to z_{t+2} \to \ldots$ Errors accumulate. The learned $f$ has never seen its own predictions as input during training.

The paper uses something like teacher forcing during training but acknowledges the issue. Tom's right that for long-horizon tasks (which contact tasks often are), this is serious. They test rollout length maybe 10-20 steps max? Not enough for real manipulation sequences.

- [ ] ask Priya if she's seen good solutions beyond teacher forcing curriculum
- [ ] check our soft gripper rollouts - how long before prediction drift becomes unusable

Need to think about this more for our own model. Maybe hierarchical prediction helps, or better latent regularisation. Will revisit next week.
