---
id: 5bz78wpw0k
---

# Score matching in one page

## Score function

The score function is the gradient of the log probability: $s_\theta(\mathbf{x}, t) = \nabla_\mathbf{x} \log p_t(\mathbf{x})$.

In diffusion models, we perturb data with noise according to a schedule, so at timestep $t$ we have a distribution $p_t(\mathbf{x})$ over noisy versions of the original data. The score tells us the direction of highest density in that noisy space. If we can learn the score at each noise level, we can reverse the process: start from pure noise and follow the score gradients back to the data.

The key insight is that we don't need to explicitly model $p_t(\mathbf{x})$ to learn its score. We can train directly on the score using score matching objectives, which sidestep computing the partition function.

## Denoising score matching

Score matching minimizes

$$\mathbb{E}_{t, \mathbf{x}_0, \mathbf{x}_t} \left[ \left\| s_\theta(\mathbf{x}_t, t) - \nabla_{\mathbf{x}_t} \log p(x_t | x_0) \right\|^2 \right]$$

where $\mathbf{x}_t$ is the data corrupted by noise at level $t$.

The denoising version is neat because $p(\mathbf{x}_t | \mathbf{x}_0)$ is a Gaussian (by design of the noise schedule), so its score has a closed form:

$$\nabla_{\mathbf{x}_t} \log p(\mathbf{x}_t | \mathbf{x}_0) = -\frac{\mathbf{x}_t - \sqrt{\bar{\alpha}_t} \mathbf{x}_0}{\sqrt{1 - \bar{\alpha}_t}}$$

This means we never need to estimate gradients; we work with Gaussian noise and can directly compute the target. In practice, we sample $\mathbf{x}_0$ from the data, add Gaussian noise to get $\mathbf{x}_t$, and train the network to predict that score. Much cleaner than trying to match log-derivatives of an unknown $p_t(\mathbf{x})$.

The name "denoising score matching" comes from the fact that the score at level $t$ tells us how to denoise: it points toward cleaner data. #research

## Noise prediction form

Now here's the algebraic trick. Rearrange the target score:

$$\nabla_{\mathbf{x}_t} \log p(\mathbf{x}_t | \mathbf{x}_0) = -\frac{\mathbf{x}_t - \sqrt{\bar{\alpha}_t} \mathbf{x}_0}{\sqrt{1 - \bar{\alpha}_t}}$$

Let $\boldsymbol{\epsilon} = \mathbf{x}_t - \sqrt{\bar{\alpha}_t} \mathbf{x}_0$ be the noise added to $\mathbf{x}_0$. Then

$$\nabla_{\mathbf{x}_t} \log p(\mathbf{x}_t | \mathbf{x}_0) = -\frac{\boldsymbol{\epsilon}}{\sqrt{1 - \bar{\alpha}_t}}$$

If we parameterize our score network as $s_\theta(\mathbf{x}_t, t) = -\frac{\boldsymbol{\epsilon}_\theta(\mathbf{x}_t, t)}{\sqrt{1 - \bar{\alpha}_t}}$, then minimizing the score matching objective is equivalent to minimizing the noise prediction loss:

$$\mathbb{E} \left[ \| \boldsymbol{\epsilon}_\theta(\mathbf{x}_t, t) - \boldsymbol{\epsilon} \|^2 \right]$$

This is why most implementations (DDPM, Diffusion Policy) train a network to predict the added noise rather than the score directly. It's mathematically the same thing, just reparameterized. The noise prediction form is often more stable in practice.

## Link to diffusion policy

In robot learning, [[Diffusion policy basics#Open questions]] we use diffusion models as a conditional action denoiser. The idea: given an observation, train the diffusion model to denoise action sequences sampled from a noisy prior. During inference, we start with random noise in action space and iteratively denoise conditioned on the observation.

The score matching framework explains why this works. The policy network learns $s_\theta(\mathbf{a}_t | \mathbf{o})$ or equivalently the noise prediction version $\boldsymbol{\epsilon}_\theta(\mathbf{a}_t, t | \mathbf{o})$. The same loss applies: train it to predict the noise that was added during diffusion.

One tension: [[Diffusion policy basics#Open questions]] full DDPM reverse diffusion takes 1000 steps, but we can't afford that at inference time for real-time control. [[Why does DDIM work]] addresses this by using a non-Markovian deterministic reverse process that shares the same training objective, letting us skip steps. So we train on denoising score matching, but infer with DDIM in 16 or 32 steps.

The connection to the score-based SDE formulation (see [[Score SDE]]) is that denoising score matching is one instance of a more general framework. [[Score SDE]] unifies DDPM and explicit score matching under a single view: both are learning the score of the perturbed distribution along some forward SDE. But that's a longer read; this one-page version stays concrete: match the score via noise prediction, condition on observations, and trust that DDIM will accelerate inference.
