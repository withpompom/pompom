---
tags:
  - code
  - code/python
---

## The mistake

Reused the same key across a batch in vmap. Looked like this:

```python
key = jax.random.PRNGKey(0)
noisy_rollouts = jax.vmap(lambda x: rollout_with_noise(x, key))(batch)
```

Got identical noise in every single rollout. Should have been obvious, but I stared at the output for twenty minutes before it clicked. The key was fixed across the map, of course every trajectory gets the same random numbers.

Related to [[JAX vmap and jit]] issues but different: not a recompilation problem, just wrong semantics.

## Pattern that works

Split the key first, then vmap:

```python
key = jax.random.PRNGKey(0)
keys = jax.random.split(key, batch_size)
noisy_rollouts = jax.vmap(lambda x, k: rollout_with_noise(x, k))(batch, keys)
```

Every element in `keys` is a fresh key derived from the original. Now each rollout gets independent noise.

> [!tip]
> Split once before vmap, not inside it. Inside is wasteful and defeats the point.

## Still confusing

Why does split work at all? The math: `split` is deterministic but produces two keys that are cryptographically independent from the parent and each other. So you can call it repeatedly and get a tree of keys, all independent. Related to [[reproducibility seeds]], you want determinism for debugging but independence for the actual noise.

Also annoying: how many times to split? If I'm doing nested vmaps (batch and time steps), do I split for the batch size, then split each key again for the trajectory length? Yes, I think so. Haven't tested thoroughly yet.

Tom said he uses a different pattern with `fold_in` which apparently is faster. Need to ask him about that.
