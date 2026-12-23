## Quick checks

- [x] Reduce batch size first - usually the culprit. Try halving it.
- [ ] Enable bf16 autocast. See [[bf16 vs fp16]] for the snippet. Roughly 2x memory savings and often faster on newer GPUs.
- [ ] Check if model is actually on GPU: `print(next(model.parameters()).device)`. Sounds obvious but have wasted hours on this.
- [ ] Look at batch size again. Then again.

## Hunting leaks

If batch size reduction and bf16 don't help, something is holding onto memory between iterations.

```python
torch.cuda.empty_cache()
torch.cuda.reset_peak_memory_stats()

# ... run iteration ...

print(torch.cuda.memory_summary())
```

Run this before and after a single forward/backward pass. The memory_summary output shows allocated vs reserved - big gap means fragmentation or a leak.

- [x] Check for detached tensors being stored in lists/dicts outside the loop. Easy to miss in logging code.
- [ ] Verify optimizer state isn't duplicated. `len(optimizer.state_dict()['state'])` should match number of parameters.
- [ ] Inspect hook outputs - custom forward hooks can accumulate activations silently.
- [ ] Use [[gradient checkpointing]] on transformer blocks if you haven't already. Saves ~40% of activation memory, though slower by ~25%.

Common culprits: storing intermediate activations for visualization, keeping model outputs in memory for metrics calculation, bug in custom loss functions. Tom had a memory leak once because he was saving all attention maps - looked obvious in hindsight.

## When nothing works

- [ ] Profile with `torch.profiler` to see which ops consume most memory. Sometimes it's an unexpected layer.
- [ ] Check if using a pretrained backbone - does it have unnecessary heads/layers? Strip them.
- [ ] Consider gradient accumulation: update weights every N batches instead of 1. Trades compute for memory.
- [ ] Split model across GPUs if available, though DDP overhead can be annoying for small models.
- [ ] Genuinely reconsider if full precision training is necessary. 24GB is tight for large transformers.

#code/pytorch
