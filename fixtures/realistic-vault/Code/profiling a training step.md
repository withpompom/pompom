---
tags:
  - code
  - code/pytorch
---

Used `torch.profiler.profile` with `schedule=torch.profiler.schedule(wait=1, warmup=3, active=5)` to avoid measuring cold start. Traced the whole training loop over 9 steps. Set `record_shapes=True` and `profile_memory=False` (too noisy). Exported to Chrome timeline format for visual inspection, but the text summary was clearer.

```python
with torch.profiler.profile(
    activities=[torch.profiler.ProfilerActivity.CPU, 
                torch.profiler.ProfilerActivity.CUDA],
    schedule=torch.profiler.schedule(wait=1, warmup=3, active=5),
    on_trace_ready=torch.profiler.tensorboard_trace_handler('./profile')
) as prof:
    for batch in train_loader:
        output = model(batch)
        loss = criterion(output, batch['target'])
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        prof.step()
```

## Profiler setup

## What I found

| Component | Time % |
|-----------|--------|
| Data loading + transfer | 38 |
| Attention forward/backward | 41 |
| Optimizer step | 9 |
| Other ops | 12 |

Data loading is eating more than I thought. Checked [[DataLoader workers hang]] - not hanging, but there's probably I/O bottleneck. The H5 file with trajectory data is on a network mount (mistake). Attention is expected to dominate the world model, but 41% suggests the encoder could benefit from [[torch.compile notes]] - it's pure forward pass with no control flow.

I'm already using [[gradient checkpointing]] on the transformer blocks, which bought us back 25% speed at 40% memory savings. Without it the attention overhead would be even worse.

## Next things to try

- Move training data to local SSD, re-profile the DataLoader time.
- Try `torch.compile` on the encoder part (no graph breaks), measure the 1.4x speedup mentioned in notes.
- Look at batch size: currently 16, maybe larger batches amortise data loading better. But memory is tight with checkpointing.
- Check if we're doing unnecessary copies during data transfer to GPU.
- Revisit whether we actually need all those attention heads in the encoder - dimension reduction there could help.
