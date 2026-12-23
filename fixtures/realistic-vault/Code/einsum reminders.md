---
id: p2670qnskz
---

batched attention: `einsum('bnh,bnh->bn', q, k)` instead of reshaping. pairwise distances: `einsum('ni,nj->ij', x, x)` then sqrt. saves thinking.

remember $d_k$ scaling: `einsum('bnh,bnh->bn', q, k) / sqrt(d)` not after reshape nonsense.

also see [[numpy broadcasting gotchas]] - silent (N,) vs (N,1) bugs bite hard. assert shapes before einsum.

#code/pytorch

```python
# attention logits
scores = einsum('bqd,bkd->bqk', Q, K) / sqrt(d_k)
# pairwise: ||x_i - x_j||^2 = x_i^2 + x_j^2 - 2*x_i*x_j
xx = einsum('nd,nd->n', x, x)  # diag
xy = einsum('ni,nj->ij', x, x)
D_sq = xx[:, None] + xx[None, :] - 2*xy
```

$$\text{Attention}(Q, K, V) = \text{softmax}\left(\frac{QK^T}{\sqrt{d_k}}\right)V$$
