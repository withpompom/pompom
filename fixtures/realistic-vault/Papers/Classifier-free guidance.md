---
id: pp3148fy5k
tags:
  - paper
authors: "Ho, Salimans"
year: 2022
venue: NeurIPS workshop
---

# Classifier-free guidance

Train a single diffusion model with the condition randomly dropped during training (set to null with some probability). Then at inference, compute both the conditional score $s_\theta(x_t, c)$ and unconditional score $s_\theta(x_t, \emptyset)$, and mix them:

$$\tilde{s}_\theta = s_\theta(x_t, \emptyset) + \omega(s_\theta(x_t, c) - s_\theta(x_t, \emptyset))$$

where $\omega$ controls guidance strength. This avoids training a separate classifier, which is why Diffusion Policy can do cheap guidance over action trajectories. See [[DDPM]] for the sampling loop.
