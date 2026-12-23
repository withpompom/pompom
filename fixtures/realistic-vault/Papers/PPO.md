---
tags:
  - paper
  - research/robot-learning
authors: Schulman et al.
year: 2017
venue: arXiv
---

Clipped surrogate objective - elegant and boring. The $\text{clip}(\frac{\pi_\theta(a|s)}{\pi_{\text{old}}(a|s)}, 1-\epsilon, 1+\epsilon)$ term just works. It's everywhere now, the default RL baseline for everything.

Robust enough that even massive domain randomization experiments like [[Dactyl 灵巧手]] can lean on it without worrying much. See [[PPO reminder]] when I forget the exact hyperparameters again.

$$L^{\text{CLIP}}(\theta) = \hat{\mathbb{E}}_t[\min(r_t(\theta)\hat{A}_t, \text{clip}(r_t(\theta), 1-\epsilon, 1+\epsilon)\hat{A}_t)]$$

Not exciting but it just keeps working.
