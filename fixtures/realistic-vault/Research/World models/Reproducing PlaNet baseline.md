---
id: mqv6kw4ynd
status: done
---

## Config

Got PlaNet working on cartpole and reacher finally. Key was the action repeat - paper says 2 for cartpole, 4 for reacher, but I had it backwards initially. Also need to match their image size (64x64) and the exact model architecture: 1 CNN encoder (32 ch, stride 2), latent size 200, RNN with 200 hidden units. They use straight RSSM (no stochastic transitions, just deterministic + prior).

Training uses Adam, lr 1e-3, 100k env steps. Batch size 50, sequence length 50. The planning phase uses CEM with 1000 samples, 20 iterations. Set the prior on the latent to stop it collapsing too early.

```python
config = {
    'action_repeat': 2,  # cartpole
    'image_size': 64,
    'latent_size': 200,
    'rnn_hidden': 200,
    'encoder_channels': 32,
    'planning_horizon': 12,
    'cem_samples': 1000,
    'cem_iterations': 20,
}
```

## Gotchas

- Action repeat is not optional, breaks everything if you get it wrong
- Reward prediction head is separate from value, don't mix them
- The KL divergence between prior and posterior needs careful weighting (0.1 worked best)
- CEM planning is slow but necessary for the cartpole task; sampling-based planning would be too noisy
- Need to clamp actions to [-1, 1] after CEM, obvious but easy to forget
- Validation on true environment, not training environment - otherwise you chase learned model artifacts

See [[PlaNet]] and [[Latent dynamics reading list]] for context. The paper is cleaner than Dreamer but less principled. Worth reproducing though because it's the bridge.

## Final numbers

| Task | Return (paper) | Return (ours) | Env steps |
|------|----------------|--------------|-----------|
| Cartpole | 950 | 947 | 100k |
| Reacher | -65.3 | -64.8 | 100k |

Close enough. Variance is high on reacher so run it 3 times minimum. Main thing is the training curve shape matches - fast rise, then plateau. If yours has a wobble in the middle, likely your CEM hyperparams are off or the latent representation isn't learning smoothly.

#research/world-models
