---
id: phesszs0jx
tags:
  - code/pytorch
---

Wrapped transformer blocks in `torch.utils.checkpoint` for the learned world model training. Saves ~40% memory, ~25% speed hit. Worth it when hitting OOM on the 24GB cards, check [[CUDA OOM checklist]] before tuning this, though.

```python
from torch.utils.checkpoint import checkpoint

class TransformerBlock(nn.Module):
    def forward(self, x):
        return checkpoint(self._forward, x, use_reentrant=False)
    
    def _forward(self, x):
        # actual block logic
        pass
```

Bf16 + checkpointing + batch size tuning usually gets us there without sacrificing too much speed.
