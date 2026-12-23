---
id: yz80yj8gk2
tags:
  - research/world-models/latent
---

Prior sampling during imagination, posterior only on real rollouts. Got confused in run 9 - was feeding posterior states into policy, completely breaks the whole point. Need to be more careful with the sampling logic when switching between offline and online phases. #research/world-models/latent
