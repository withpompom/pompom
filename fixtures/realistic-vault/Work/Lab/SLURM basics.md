---
id: 4qksec74y7
---

# SLURM basics

Quick reference for cluster job submission. The cluster runs SLURM and I keep forgetting which flags do what. #work/admin

## Submitting a job

Basic sbatch command:

```bash
sbatch --job-name=gripper_v2 \
  --time=24:00:00 \
  --mem=32G \
  --cpus-per-task=8 \
  --gres=gpu:1 \
  train.sh
```

Key flags:
- `--time`: Wall-clock limit in HH:MM:SS. Jobs die at this point, no mercy.
- `--mem`: Total memory for the job. Use G or M suffix.
- `--cpus-per-task`: CPU cores. For PyTorch data loading, 8 is usually enough.
- `--gres=gpu:N`: Request N GPUs. Check [[GPU quota]] first, we're capped at 8 total and contention is real.
- `--job-name`: Shows in squeue output. Use something you can grep.
- `--output=logs/%j.log`: Redirect stdout/stderr. %j is the job ID.
- `--partition=gpu`: Sometimes needed if you have multiple partitions. Ask Dr Okafor if unsure.

The script itself (train.sh) should load your environment. I always do:

```bash
#!/bin/bash
module load cuda/11.8
source activate world_models
cd /home/qiao/projects/gripper
python train.py --config config.yaml
```

See [[Conda env on cluster]] for setting up the env properly on the cluster nodes, it's not automatic.

For interactive work, use `srun --pty bash` instead of sbatch. Useful for debugging before submitting long jobs.

## Array jobs

For hyperparameter sweeps or multi-seed runs, use array jobs instead of launching 24 separate sbatch commands. See [[slurm array jobs]] for the detailed approach, but the template is:

```bash
sbatch --array=0-23%6 \
  --job-name=sweep_gripper \
  --time=12:00:00 \
  --mem=16G \
  --gres=gpu:1 \
  sweep.sh
```

The `%6` throttles to 6 jobs running at once, adjust based on quota and what else is running. Inside sweep.sh, index into your configs using $SLURM_ARRAY_TASK_ID. This is cleaner than writing a loop that submits 24 jobs manually.

Output files go to `slurm-%A_%a.log` by default (%A is array job ID, %a is task index). Rename with `--output` if you want.

## Monitoring and cancelling

Check job status:

```bash
squeue -u qiao
```

Shows job ID, name, state (R for running, PD for pending), time used. Add `--long` for more columns.

Monitor a specific job:

```bash
sstat -j 1234567
```

Shows CPU, memory, and GPU usage in real time. Useful for checking if you're actually using what you requested.

Check job history (finished jobs):

```bash
sacct -u qiao --state=COMPLETED,FAILED --format=JobID,JobName,State,ExitCode,Elapsed
```

To cancel:

```bash
scancel 1234567           # single job
scancel --jobname=sweep_gripper  # all jobs with this name
```

Watch out for array job cancellation, `scancel 1234567` kills the whole array. Use `scancel 1234567_2` to kill task 2 only.

Preempted jobs need special handling. Check [[slurm preemption]] for checkpoint recovery and automatic requeuing. The lab runs preemptible partitions sometimes, so know the difference between a preemption (recoverable) and a regular failure (not).

Also: before running large sweeps, check [[GPU quota]]. Tom has been queuing overnight runs and we hit limits. Same for scratch space, see [[Checkpoint cleanup]] to manage old checkpoints, otherwise you'll fill /scratch and everything breaks.

## Common errors

**"Job violates accounting/QOS constraints"**: Requesting more time or memory than your QOS tier allows. Ask Dr Okafor to check your account limits, or see [[Cluster account renewal]] if your allocation expired.

**"Invalid partition"**: You specified a partition that doesn't exist. Default partition usually works. Check `sinfo` to list available partitions.

**"Exceed GPU count per user"**: You're at quota. Either wait, or cancel a lower-priority job. Check [[GPU quota]] for context on what's running.

**Job runs but crashes with CUDA errors**: Environment not loaded properly. Make sure your sbatch script loads the cuda module before activating conda. See [[Conda env on cluster]].

**Sigterm after wall time**: You set `--time` too short. PyTorch distributed training can be slow to initialize. Add buffer time.

**Job stays in PD (pending) forever**: Usually queue is full or you're asking for an impossible combo (8 GPUs + 256GB mem). Check what's actually available with `sinfo -N -l`.

**Output file is empty**: sbatch script failed to run at all. Common cause: script not executable, or wrong path. Test locally first.
