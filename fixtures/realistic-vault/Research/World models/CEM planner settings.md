---
tags:
  - research/world-models/latent
---

# CEM planner settings

512 samples, 6 iterations, top 10% elites, horizon 12. Tried bumping samples to 1024 - no gain. Horizon 20 made things worse, see [[Planning horizon sweep]].

```python
cem_config = {
    'num_samples': 512,
    'num_iterations': 6,
    'elite_fraction': 0.1,
    'horizon': 12
}
```

Sticking with this. Model errors really do compound beyond 12 steps.
