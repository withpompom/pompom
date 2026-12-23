---
tags:
  - code/python
---

## Mental model

vmap is the key insight - you can write the dynamics step for a single trajectory, then vmap over the batch dimension. So instead of manually stacking inputs and unstacking outputs, you just declare which axis is the batch. The function you write stays clean.

```python
def step(state, action):
    # single trajectory logic
    next_state = state + action * dt
    return next_state

# then
batched_step = jax.vmap(step)
next_states = batched_step(states, actions)  # states shape (batch, state_dim)
```

But the magic breaks if you're not careful. jit and vmap compose, which is good - you can jit the vmapped function. The real win is that jit sees the loop unroll through all the vmap calls, so it can optimize across rollout steps. Much better than PyTorch's approach with [[torch.compile notes]].

The tricky part: inside vmap, you can't access the batch size or index. You have to think in terms of "what happens to one element" and let vmap handle the rest.

## Recompilation traps

jit recompiles if the shape or dtype of inputs changes. This is obvious but easy to miss in practice.

| Trap | Symptom | Fix |
|------|---------|-----|
| Variable rollout length | Different trajectory lengths force recompile | Pad all rollouts to max length, use mask |
| Stochastic sampling | Different random keys trigger recompile | Use static_argnums for the RNG key |
| Python control flow | if statements based on input values | Use jnp.where or lax.cond instead |

The worst one was variable batch sizes during training. I was sampling different numbers of trajectories per step. Every batch size = new graph, total waste. Fixed it by always padding to a fixed batch size and masking out unused rollouts.

static_argnums is crucial but feels magical. You mark certain arguments as static (won't be traced), so they don't trigger recompilation when they change. Use it for boolean flags, RNG keys, trajectory lengths if they're truly fixed.

## PyTorch comparison

PyTorch doesn't have vmap. You either manually loop over batch elements (slow) or write batch logic into your forward pass (verbose). torch.compile tries to optimize but often hits [[world model rollout drift]] issues where the graph breaks on control flow you didn't notice.

JAX makes you think differently - compositional, functional, explicit about where the batch is. Slower to write at first. But once it compiles, it's noticeably faster than equivalent PyTorch code.
