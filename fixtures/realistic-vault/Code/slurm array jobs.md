---
tags:
  - code/tools
---

## Template

Basic setup for a 24-seed sweep using sbatch array:

```bash
#!/bin/bash
#SBATCH --array=0-23
#SBATCH --job-name=sweep_exp
#SBATCH --time=04:00:00
#SBATCH --gpus=1

# Config list - order matters for indexing
configs=(
  "lr=0.001,batch=32"
  "lr=0.001,batch=64"
  "lr=0.01,batch=32"
  # ... etc
)

# Index into array using SLURM_ARRAY_TASK_ID
config=${configs[$SLURM_ARRAY_TASK_ID]}

# Pass seed to script - use task ID or derive from it
python train.py --config "$config" --seed $((42 + SLURM_ARRAY_TASK_ID))
```

The key is using `$SLURM_ARRAY_TASK_ID` to index into your config array. Since bash arrays are 0-indexed and task IDs start at 0, it maps directly. This beats writing 24 separate job scripts.

For [[reproducibility seeds]], make sure your PyTorch setup handles worker seeds properly - the standard helper catches the easy mistakes.

## Throttling

Don't submit 24 jobs all at once if resources are tight. Use `--array=0-23%6` to limit concurrent tasks to 6. The cluster scheduler will queue remaining tasks and start them as others finish.

```bash
#SBATCH --array=0-23%6
```

Good for when you're sharing the GPU and don't want colleagues to hate you, or if your job is I/O bound and spawning everything at once will trash the filesystem.

## Collecting results

Each task writes logs to `slurm-<jobid>_<taskid>.out` by default. Set custom output with `--output=logs/run_%a.log` where `%a` expands to the array task ID.

Collect results in a post-processing script that loops over task IDs and reads from `results/seed_<taskid>/` or wherever your experiment outputs go. Use a simple Python script to aggregate metrics.

If a job gets [[slurm preemption]], the whole array doesn't restart automatically - you'll need to requeue individual failed tasks. Check exit codes in your results directory and resubmit only those that failed.
