## Sweep config

Bayesian sweep over learning rate and horizon length using wandb. Config:

```yaml
program: train.py
method: bayes
metric:
  name: success_rate
  goal: maximize
parameters:
  lr:
    min: 1e-4
    max: 1e-2
  horizon:
    min: 4
    max: 24
early_terminate:
  type: hyperband
  min_iter: 50
```

Running locally works fine. The Bayes optimizer needs about 20 runs to explore the space properly. Started with 32 parallel agents but that's overkill for hyperband. Dropped to 16.

Horizon length is the tricky one - from [[Planning horizon sweep]], we know the peak is around 12 steps, so the search should find that. Curious whether learning rate interacts with it.

## Agents on slurm

Use [[slurm array jobs]] for scaling this across a cluster. Create a JSON file with all sweep configs, launch with sbatch --array=1-32%6, and have each agent pull its config by SLURM_ARRAY_TASK_ID. Much cleaner than doing wandb agent loops in a job script.

Agent setup:
- Each task runs one wandb agent session in offline mode
- sync to wandb after, using the run ID to upload logs
- Timeout after 6 hours per run to avoid queue buildup

Pull final metrics with [[jq recipes]] once everything finishes.

#code/tools #code/python

## Annoyances

- wandb's Bayes optimizer is slow to initialize on first few runs. Real overhead, not just the training.
- Horizon as continuous parameter is silly; made it discrete in practice (4, 8, 12, 16, 20, 24).
- Comparing raw success rates across sweeps is annoying when seed variability is high. Need to look at confidence intervals properly.
- Haven't yet figured out whether to use [[tensorboard vs wandb]] for live monitoring during slurm runs. tensorboard is more local and faster, but wandb's remote sync is nice for not having to worry about keeping the job alive.

Honestly, should just write a thin wrapper that handles sweep config generation and job submission. Doing this ad hoc every time is tedious.
