---
tags:
  - paper
  - paper/to-reread
authors: Song et al.
year: 2021
venue: ICLR
read: 2024-04-05
---

## Why read this

Song et al.'s 2020 paper is supposedly the unifying framework everyone cites when they talk about diffusion models as SDEs. Wanted to understand it properly rather than just nodding along when colleagues mention it. Also keeps coming up in [[Flow matching]] discussions, need to know what I'm comparing against.

The paper connects [[DDPM]] to score matching through the lens of stochastic differential equations. If I can follow this, the theory underneath all the recent work should click into place. Started reading in late November; it's been slow going.

## Forward SDE

The key idea: instead of thinking about discrete timesteps $t = 0, 1, \ldots, T$, think of a continuous process. You start with data $\mathbf{x}_0 \sim p_{\text{data}}$ and gradually add noise according to an SDE:

$$d\mathbf{x} = \mathbf{f}(\mathbf{x}, t) \, dt + g(t) \, d\mathbf{w}$$

where $\mathbf{w}$ is a standard Brownian motion. The drift term $\mathbf{f}$ and diffusion coefficient $g$ define how the process evolves.

For the variance-exploding (VE) formulation, you get pure noise: $d\mathbf{x} = \sqrt{\frac{d\sigma^2}{dt}} \, d\mathbf{w}$. For variance-preserving (VP), you have a drift pulling towards zero. Both end up at noise if you run them long enough.

This part made sense. It's a cleaner way to write what DDPM does with its $\alpha_t$ schedule, just continuous instead of discrete.

- [x] Read pages 1-4 carefully
- [ ] Check the connection to $\beta_t$ schedule

The marginal distribution at any time $t$ is $p_t(\mathbf{x})$. Because you know the forward process exactly, you can write down what $p_t$ is (it's a Gaussian mixture, or more precisely, $\mathbf{x}_t$ has a known distribution given $\mathbf{x}_0$). This is crucial for everything that follows.

## Reverse SDE and score

Here's the clever bit. If you know the score $\nabla_\mathbf{x} \log p_t(\mathbf{x})$ at every point and time, you can reverse the SDE:

$$d\mathbf{x} = \left[\mathbf{f}(\mathbf{x}, t) - g(t)^2 \nabla_\mathbf{x} \log p_t(\mathbf{x})\right] dt + g(t) \, d\overline{\mathbf{w}}$$

where $d\overline{\mathbf{w}}$ is a reverse-time Brownian motion. Run this from $t = T$ (pure noise) back to $t = 0$ (data) and you generate samples. This is Anderson's result from 1982, apparently.

The score $\nabla_\mathbf{x} \log p_t(\mathbf{x})$ tells you which direction to move to increase the probability density. So the reverse SDE pulls you towards high-probability regions.

> [!note]
> The score is exactly what score matching learns, that's the whole point. DDPM learns to predict noise, but that's equivalent to learning the score of the perturbed distribution.

Training: you use score matching to fit $s_\theta(\mathbf{x}_t, t) \approx \nabla_\mathbf{x} \log p_t(\mathbf{x})$ on samples from the forward process.

This part also tracked okay. The connection to DDPM is clear: the denoising network learns the score.

## Probability flow ODE

This is where I hit the wall. They claim you can convert the SDE into a deterministic ODE:

$$d\mathbf{x} = \left[\mathbf{f}(\mathbf{x}, t) - \frac{1}{2} g(t)^2 \nabla_\mathbf{x} \log p_t(\mathbf{x})\right] dt$$

Same drift as the reverse SDE, but no noise term. So it's deterministic.

The claimed property: the ODE samples from the same marginal distribution $p_t$ at each $t$. That surprised me. Why would removing the noise keep the distribution the same? Sam says it's a consequence of the Fokker-Planck equation and conservation of probability, but I didn't work through it.

> [!warning]
> I need to properly derive why the probability flow ODE gives the same $p_t$. Just accepting it makes the rest feel like hand-waving.

The practical motivation seems to be: ODE solvers are cheaper and more reliable than SDE samplers. You get adaptive timesteps, better error control, etc. That makes sense.

- [ ] Work through Fokker-Planck for ODE case with Sam
- [ ] Check numerical experiments comparing ODE vs SDE sampling

They also claim the ODE gives a bijection between noise and data, which enables likelihood calculation. Again, feels plausible but I didn't verify it.

## What I did not get

The transition from "the reverse SDE has this form" to "the ODE has this form" feels like a leap. I see the algebra, subtract half the diffusion squared, but not the intuition. Why does that specific adjustment preserve the distribution?

Also struggling with the measure-theoretic side. They're comparing SDEs and ODEs defined on different spaces (or are they?). The regularity conditions needed for all this to work are glossed over.

The connection to [[Latent Diffusion#Doubts]] isn't direct, but I wonder how the ODE view helps when you're working in latent space. Presumably the latent forward process also admits an SDE?

## Link to flow matching

[[Flow matching]] uses a similar idea, define a path from noise to data, but regresses a velocity field instead of a score. The probability flow ODE gives you one specific path (the one from the reverse SDE). Flow matching asks: what if you use a different path? Can you make it simpler to learn?

That's where the computational gain comes from. Less iterative refinement needed.

For now, I'm setting this aside until I can work through the ODE derivation properly. The forward SDE and reverse SDE make sense; the ODE is the missing link.

See also: [[Score matching in one page|score matching]]
