---
id: at2uvw
tags: [research]
---

# Attention

Each token builds a query, a key and a value. The output for a token is a weighted average of all values, weighted by how well its query matches each key:

$$
\mathrm{Attention}(Q, K, V) = \mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V
$$

Dividing by $\sqrt{d_k}$ keeps the softmax from saturating when the vectors are long. Used in every [[Transformer]].
