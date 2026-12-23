---
tags:
  - code/pytorch
---

## Numbers

Ran torch.compile on the encoder this afternoon. Base model runs at ~12ms per forward pass on the test set. With compile (using the default eager backend for now), down to ~8.5ms. That's 1.4x speedup, which is decent but not earth-shattering. Compiled version is stable across runs, no variance issues.

Tried the full pipeline including the dynamics model: 1.2x overall because the bottleneck shifts to data loading and the decoder. compile doesn't help much with small tensors or sparse operations, which we do a lot of.

| Component | Base (ms) | Compiled (ms) | Speedup |
|-----------|-----------|---------------|---------|
| Encoder | 12.0 | 8.5 | 1.4x |
| Dynamics | 8.2 | 7.9 | 1.04x |
| Full pipeline | 35.5 | 29.7 | 1.2x |

## Graph breaks

The issue: our encoder has several if statements that check `feature_dim > 64` to decide between two attention mechanisms. torch.compile can't trace through Python control flow, so it breaks the graph. Each break means recompiling a separate subgraph, which defeats the purpose.

Rewrote it using `torch.where` and masking instead. Ugly but it works. This is similar to the problem we hit with JAX (see [[JAX vmap and jit]]) - the frameworks want pure tensor operations, not Python logic.

```python
# Before: breaks graph
if self.feature_dim > 64:
    x = self.attn_sparse(x)
else:
    x = self.attn_dense(x)

# After: single graph
mask = self.feature_dim > 64
x_sparse = self.attn_sparse(x)
x_dense = self.attn_dense(x)
x = torch.where(mask, x_sparse, x_dense)
```

Also had graph breaks from the for loop over rollout timesteps. That's architectural though - need to think about whether to unroll or handle differently.

## Decision

Probably worth keeping compile on the encoder for deployment. The 1.4x is real and the code refactor is minimal. Won't solve the rollout problem yet. Need to benchmark against the JAX version when that's ready - suspect vmap+jit will handle the batch dimension better anyway.
