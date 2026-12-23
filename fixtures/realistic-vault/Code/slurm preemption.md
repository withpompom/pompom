---
id: rs3k692wps
---

## The problem

The cluster preempts jobs when higher-priority work comes in, which kills everything mid-training. Losing 6 hours of gripper experiments because a job got SIGKILLed is not happening again. SLURM can send SIGUSR1 a few minutes before the axe falls, so we have time to save state and restart cleanly.

Set `--signal=SIGUSR1@120` in the sbatch flags (or the submission script). That gives 2 minutes to checkpoint before SIGKILL. Bit tight, but our models save in ~30 seconds so it works. The PI's group had some friction about cluster usage, so check [[cluster etiquette#Interactive sessions]] before job submission - we're meant to be reasonable about partition choice and duration.

## Signal handler

Catch SIGUSR1 in the training loop. Python example:

```python
import signal
import sys

checkpoint_requested = False

def handle_preemption(signum, frame):
    global checkpoint_requested
    checkpoint_requested = True
    print("Preemption signal received, saving checkpoint...", file=sys.stderr)

signal.signal(signal.SIGUSR1, handle_preemption)
```

Then in the training loop, check the flag and save when it's set. Store the checkpoint with a consistent name so the requeue step knows where to find it. Also log which epoch/step you're at.

> [!tip]
> Use a temporary checkpoint file while writing, then atomic rename to the final path. Preemption during I/O can corrupt things.

## Requeue

Add `--requeue` to sbatch. SLURM will automatically resubmit the job when it runs out of time. On restart, check if a checkpoint exists and resume from it - load the model weights, optimizer state, step counter, everything.

For [[slurm array jobs]] sweeps, this is crucial. A 24-seed parameter sweep throttled with `%6` can take days; losing progress on half the seeds is painful. The checkpoint pattern should include the array task ID so each seed has its own recovery file.

Manage checkpoint bloat - [[Checkpoint cleanup]] is now a weekly cron because we're at 94% on scratch. Only keep the latest checkpoint per run, or final-model-only for paper runs. Otherwise the preemption-friendly workflow just trades wall time for storage hell.

#code/tools
