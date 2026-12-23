---
id: 1akwkwtn6n
tags:
  - code
  - code/tools
---

## Why bother

Container images mean reproducibility across machines and don't fill home quotas with conda env bloat. The cluster has Apptainer (the fork of Singularity) and it plays nicely with SLURM. PyTorch, CUDA 12.1, and all the gripper training deps go into a single .sif file. Also means I can debug locally in Docker, convert to .sif, and know it will run the same way on the 24GB A100s. Beats the "works on my machine" death spiral. See [[cluster etiquette]] for queue policy and [[集群 cluster 笔记]] for the actual cluster commands.

## Building the image

Start with a Dockerfile. Keep it minimal and layer-smart so rebuilds don't resync everything.

```dockerfile
FROM nvidia/cuda:12.1.0-cudnn8-runtime-ubuntu22.04

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3.11 python3.11-dev python3.11-venv \
    git build-essential && \
    rm -rf /var/lib/apt/lists/*

ENV PYTHONUNBUFFERED=1
WORKDIR /workspace

COPY requirements.txt .
RUN python3.11 -m pip install --no-cache-dir -r requirements.txt

ENTRYPOINT ["/bin/bash"]
```

Build locally with `docker build -t qiao-gripper:latest .`, test it, then convert to Apptainer format on a machine with sudo:

```bash
apptainer build gripper.sif docker-daemon://qiao-gripper:latest
```

Then scp the .sif to the cluster scratch space, not home. Home quota fills stupidly fast with container images.

> [!warning]
> Do not build the .sif in home directory. Use /scratch or wherever the cluster's fast storage is. I learned this the hard way.

## Running with GPUs

Interactive job to test first:

```bash
srun --partition=gpu --gres=gpu:1 --time=0:30:00 apptainer run --nv gripper.sif
```

The `--nv` flag is essential; it binds NVIDIA libraries and the GPU devices into the container. Without it, CUDA won't see the GPU even if it's allocated.

For actual training runs, use a SLURM script (see Slurm script below). The key line is:

```bash
apptainer run --nv \
  --bind /workspace/data:/data \
  --bind /scratch/qiao:/scratch \
  gripper.sif python train.py
```

If you hit CUDA OOM, don't panic. See [[CUDA OOM checklist]] before you start tweaking batch size. Usually it's a leaked tensor somewhere in the eval loop.

## Bind mounts and cache

The container can't see cluster paths unless you bind them. `--bind src:dest` makes src visible as dest inside the container. I almost always need:

- `/workspace/data` on the cluster -> `/data` in container (training data)
- `/scratch/qiao` -> `/scratch` (outputs, logs, checkpoints)
- Home for reading configs, maybe, but be careful not to write there

Apptainer cache lives in `~/.apptainer/cache` and will fill your home quota after a few rebuilds. Fix it by setting an env var before any apptainer commands:

```bash
export APPTAINER_CACHEDIR=/scratch/qiao/.apptainer-cache
mkdir -p /scratch/qiao/.apptainer-cache
```

Put this at the top of your .bashrc on the cluster so it's automatic.

> [!tip]
> Check `du -sh ~/.apptainer/cache` every month. If it grows past a few GB, nuke it and rebuild. Marta doesn't appreciate us filling the shared scratch.

## Slurm script

Standard pattern for training jobs. For a hyperparameter sweep, adapt this with [[slurm array jobs]]:

```bash
#!/bin/bash
#SBATCH --partition=gpu
#SBATCH --gres=gpu:2
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=8
#SBATCH --time=24:00:00
#SBATCH --mem=48G
#SBATCH --job-name=gripper-train
#SBATCH --output=logs/%j.log

export APPTAINER_CACHEDIR=/scratch/qiao/.apptainer-cache

cd /workspace/gripper

apptainer run --nv \
  --bind /workspace/gripper:/workspace \
  --bind /scratch/qiao:/scratch \
  --env PYTHONUNBUFFERED=1 \
  /scratch/qiao/gripper.sif \
  python train.py \
    --config configs/baseline.yaml \
    --outdir /scratch/qiao/results/run_001
```

Submit with `sbatch train.slurm`. Monitor with `squeue -u qiao`. Logs go to `logs/` and are timestamped with the job ID.

## Things that bit me

- Forgot `--nv` once. Container ran, PyTorch imported, but torch.cuda.is_available() returned False. Spent an hour thinking my CUDA build was broken.
- Home quota filled from `~/.apptainer/cache` before I set APPTAINER_CACHEDIR. Container pulls silently failed, errors were cryptic. Now I check it monthly.
- Permissions: if the .sif is owned by you but world-unreadable, compute nodes can't execute it. `chmod 755 gripper.sif` after you build it.
- Mixing `--bind /home/$USER:/home` and trying to write there causes weird quota errors on the cluster. Just don't bind home for output.
- Dataset path hardcoded in Python code instead of a flag meant the container worked locally but failed on the cluster. Use argparse or a config file, not absolute paths.

[[uv cheatsheet]] for Python version pinning if you're rebuilding this. And keep the requirements.txt tight, pinned versions only. Rebuilds are slow enough without version solver thrashing.
