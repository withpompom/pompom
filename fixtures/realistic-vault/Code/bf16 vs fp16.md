---
tags:
  - code/pytorch
---

# bf16 vs fp16

## Why bf16

Switched the world model training to bf16 autocast last month after fp16 kept producing NaNs. Spent two days on [[loss is NaN]] and went through the whole checklist - data sanity checks, gradient clipping, log of zero issues. Nothing obvious. Then realised fp16's narrower exponent range ($E_{max} = 15$) was causing underflow on the smaller activations in the encoder branch. bf16 has the same exponent range as fp32 but half the mantissa, which is fine for our purposes.

The trade-off: fp16 is faster on most hardware, especially older GPUs. But bf16 is more numerically stable for networks with varied activation scales. Since we're running on V100s and the world model is already slow to train, the speed difference isn't catastrophic. Accuracy-wise, no noticeable drop.

Priya made a good point: bf16 degrades gracefully, whereas fp16 just silently explodes sometimes. Worth it for stability.

## Snippet

```python
from torch.cuda.amp import autocast
import torch.nn as nn

class WorldModelTrainer:
    def __init__(self, model):
        self.model = model
        self.scaler = torch.cuda.amp.GradScaler()
    
    def train_step(self, x, y):
        with autocast(dtype=torch.bfloat16):
            pred = self.model(x)
            loss = self.loss_fn(pred, y)
        
        self.scaler.scale(loss).backward()
        self.scaler.unscale_(self.optimizer)
        nn.utils.clip_grad_norm_(self.model.parameters(), 1.0)
        self.scaler.step(self.optimizer)
        self.scaler.update()
        return loss
```

## Where it still breaks

Can't use bf16 for the gripper's force sensor preprocessing. Those readings have high dynamic range and need the full fp32 precision. Had to keep that part in fp32 and just cast the tensor before feeding it to the model.

Also doesn't help if your initialisation is already broken - Wei had NaNs that bf16 couldn't save because the weight init was too aggressive. Still need to be careful with that.
