---
tags:
  - code/pytorch
  - code/python
---

## Symptoms

Training loop froze solid at epoch 3. The first two epochs ran fine, but on the third epoch the DataLoader just... stopped. No error message, no exception, just all eight worker processes hung. I could see them in `ps` as defunct, and the main process was stuck waiting on a queue that would never get data.

This only happened with `num_workers=8`. With `num_workers=0` (single process) everything worked fine, which is why it hadn't bitten me during initial testing. With `num_workers=4` it usually worked but occasionally froze. Classic sign of a multiprocessing issue.

The dataset is h5py-based: robot trajectories stored in HDF5 files. Each worker loads chunks from disk during the epoch. Pretty standard setup.

## What I tried

First instinct: increase timeout and add some debug logging to see where it was getting stuck. Nothing obvious. The workers seemed to hang right after opening a file handle.

Tried reducing `num_workers` to 4 - it helped but only sometimes. Tried `num_workers=2` and it never froze, which confirmed it wasn't a data corruption issue or something inherent to the dataset.

Started looking at the h5py docs. Ah. h5py is not fork-safe. If you open an HDF5 file in the parent process and then fork worker processes, the file handles are copied to child processes in a corrupted state. When multiple workers try to use the same handle, they deadlock.

In my case, I was opening the HDF5 file in `__init__` of the Dataset class:

```python
class RobotDataset(torch.utils.data.Dataset):
    def __init__(self, h5_path):
        self.h5_path = h5_path
        self.h5file = h5py.File(h5_path, 'r')  # WRONG
        self.data = self.h5file['trajectories']
        self.length = len(self.data)
```

This worked fine in epoch 1 and 2 by luck (workers didn't all try to access the file simultaneously), but epoch 3 with eight workers hammering it at once - bang.

## Root cause

The file handle was opened before the DataLoader forked its workers. Each fork inherited a copy of that corrupted handle. When worker processes tried to read from the dataset, they were all competing for the same poisoned file descriptor.

This is a classic multiprocessing trap with any non-thread-safe I/O library. h5py, sqlite3, some others. The docs say: if you're using multiprocessing, open file handles in the worker, not before.

## Fix

Move the file opening into `__getitem__`, or use lazy initialization:

```python
class RobotDataset(torch.utils.data.Dataset):
    def __init__(self, h5_path):
        self.h5_path = h5_path
        self.h5file = None

    def __getitem__(self, idx):
        if self.h5file is None:
            self.h5file = h5py.File(self.h5_path, 'r')
        # Now read
        data = self.h5file['trajectories'][idx]
        return data
```

Or even cleaner, use a context manager in `__getitem__`:

```python
def __getitem__(self, idx):
    with h5py.File(self.h5_path, 'r') as f:
        data = f['trajectories'][idx]
    return data
```

There's a small performance cost - opening the file on every access instead of once. But h5py is quite efficient at this, and the gain in stability is worth it. I added a simple cache wrapper to avoid thrashing if needed.

After this change: eight workers, no freezing, clean training through all epochs.

> [!warning]
> Any file I/O that happens before DataLoader forking is suspect. Check the library docs. With multiprocessing, open in the worker process, not the parent.

## Notes for next time

This is related to the kind of data alignment issues we had with [[rosbag2 to parquet]], where small mistakes in how you structure data loading can silently produce wrong results or hangs. And it connects to [[the off-by-one frame]] in that the bug didn't show up in testing because the conditions weren't quite right.

For h5py datasets:
- Always lazy-load or open in the worker
- Test with multiple workers early
- Consider switching to zarr or parquet if you're doing lots of multiprocessing (both are more friendly to this pattern)

For this project, I also need to be more careful about how I'm versioning datasets. If we switch formats again (moving to parquet eventually), the same workers-freezing issue could come up with another library if I'm not careful about initialization order.

Sam suggested I add a unit test that specifically runs with num_workers > 0. Good idea. Should be default practice.
