# reproducibility seeds

Set `torch.manual_seed()` and `np.random.seed()` at the start of every training run. This is the bare minimum and catches most issues. But it's incomplete.

## Helper function

I paste this into every repo:

```python
def set_seed(seed):
    torch.manual_seed(seed)
    np.random.seed(seed)
    random.seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
```

#code/pytorch #code/python

But the gotcha: this does not guarantee determinism on GPU. CUDA operations can still vary between runs because cuDNN uses non-deterministic algorithms by default.

## DataLoader seeds

`num_workers > 0` creates separate processes. Each worker gets its own seed via `worker_init_fn`, which PyTorch sets automatically if you've called `set_seed()`. So that part is handled. But watch out for file handles: if you open HDF5 or other non-fork-safe resources before creating the DataLoader, workers will break. See [[DataLoader workers hang#Fix]] for the debugging nightmare.

The workers seed independently of the main process, so you'll see different batches each run even with fixed main seed if you forget to set it before DataLoader creation.

## Determinism cost

For actually deterministic GPU ops:

```python
torch.backends.cudnn.deterministic = True
torch.backends.cudnn.benchmark = False
```

This disables the cuDNN heuristic that picks fast algorithms. It's slower, sometimes significantly. Only do this if you're debugging or need exact reproducibility across machines.

Single-seed runs are misleading anyway. See [[Seed variance]] - I've seen loss ranges from 410 to 690 with the same config and different seeds. Always run at least five seeds and report mean and std.
