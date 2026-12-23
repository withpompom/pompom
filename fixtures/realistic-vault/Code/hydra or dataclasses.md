---
tags:
  - code/python
---

## Hydra

Hydra is solid for larger projects. Config composition, job launching, multirun - all good things. The .yaml files make configs feel separate from code, which is nice. But honestly, watching Tom struggle with overrides and the config search path... it's doing too much. Even basic debugging gets annoying when you're chasing interpolation errors or wondering why a config key didn't resolve.

The learning curve is real. Tom spent two days wondering why his experiment wasn't picking up a parameter change. Turned out he'd misconfigured the defaults list. For a lab with 4 people max working on any given project, that's friction we don't need.

## Dataclasses and tyro

tyro is lighter. Just write your dataclasses, add some type hints, and tyro generates the CLI from them. No separate config files floating around. Everything is Python, which means I can grep it, understand it at a glance, version control it properly.

```python
@dataclass
class ExperimentConfig:
    batch_size: int = 32
    learning_rate: float = 1e-3
    model_depth: int = 3
    seed: int = 42

config = tyro.cli(ExperimentConfig)
```

Dead simple. Tom actually understands what's happening. And if I need to sweeping parameters, I can write a simple loop instead of learning Hydra's multirun syntax.

The downside: no built-in config composition if I want to reuse partial configs across experiments. But for our use case - usually 2-3 experiments running at a time, custom seeds for [[reproducibility seeds]] - it's overkill anyway.

| Feature | Hydra | tyro + dataclasses |
|---------|-------|-------------------|
| Learning curve | steep | gentle |
| Config files | separate .yaml | Python only |
| CLI generation | manual | automatic |
| Debugging | harder | straightforward |
| Team size fit | large projects | small labs |

## Decision

Going with tyro. Tom will actually use it, I'll spend less time debugging config nonsense, and it integrates cleanly with our experiment tracking. If we blow up to 20 people working on 50 different subprojects, we can revisit. For now, simpler wins.
