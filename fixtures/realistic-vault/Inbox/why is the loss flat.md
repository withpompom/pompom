---
id: wyn0v5yb2q
---

reconstruction loss completely flat after 2k steps. checked the encoder - yes, it's frozen. tried bumping lr from 1e-4 to 5e-4, nothing. need to verify the gradients are actually flowing through the decoder. this is infuriating. compare with [[Dreamer v3 notes]] - maybe the symlog thing helps? or just a dumb bug in my loss computation.

```python
# check if grads are zero
for name, param in model.decoder.named_parameters():
    if param.grad is None:
        print(f"{name}: NO GRAD")
```

#inbox
