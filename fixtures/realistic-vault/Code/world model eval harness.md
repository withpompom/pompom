---
tags:
  - code
  - code/pytorch
---

# world model eval harness

## Goals

Need a standard harness for evaluating learned world models on robot manipulation tasks. Right now evaluation is scattered: some metrics computed in notebooks, some inline with training, seeds all over the place. This is a mess and makes it hard to compare runs or trust results.

The harness should:
- Run fixed open-loop rollouts (50 steps) from held-out test episodes
- Compute per-step pixel error and perceptual loss
- Be completely separate from training code so we can eval checkpoints independently
- Log everything to wandb for easy comparison across hyperparameter sweeps
- Use fixed random seeds to ensure reproducibility

See [[Eval protocol draft]] for the longer discussion of what we should actually measure beyond pixel MSE. This harness is the foundation.

## Metrics

Compute two per-step metrics on every rollout:

1. **MSE** - mean squared error on raw pixels. Easy to compute, but as [[Why I distrust PSNR]] notes, this rewards blur and misses actual object tracking failures. Still useful as a baseline.

2. **LPIPS** - learned perceptual image patch similarity using AlexNet features. Much better signal for "does the gripper end up in the right place". Will need to cache the feature extractor.

Per-step means we get a curve showing how error compounds over the rollout. This connects directly to [[world model rollout drift]], where we saw latent representations diverge after ~15 steps even when pixel MSE stayed low.

Store results as:

| step | mse | lpips | has_contact |
|------|-----|-------|-------------|
| 0 | 0.002 | 0.015 | false |
| 1 | 0.004 | 0.018 | false |
| ... | ... | ... | ... |

Actually log to wandb as line plots so we can overlay multiple seeds and runs easily.

## Structure

Keeping eval separate from training. This means:
- Load a checkpoint from disk
- Initialize environment fresh (not reusing training buffers)
- Sample a batch of 50-step rollouts from held-out episodes
- Compute metrics
- Push to wandb
- Done

The eval script should be dumb and stateless. No training loop, no learning rate schedules, no gradient bookkeeping. Just forward passes and metric computation.

```python
def eval_world_model(
    checkpoint_path: str,
    env_config: dict,
    num_rollouts: int = 32,
    rollout_length: int = 50,
    seed: int = 42,
) -> dict:
    """
    Args:
        checkpoint_path: Path to model checkpoint
        env_config: Environment configuration
        num_rollouts: Number of test episodes to rollout
        rollout_length: Steps per rollout
        seed: Random seed for reproducibility
    
    Returns:
        Dictionary with per-step metrics averaged over rollouts
    """
    set_seed(seed)  # [[reproducibility seeds]]
    
    model = load_checkpoint(checkpoint_path)
    model.eval()
    
    env = make_env(**env_config)
    env.seed(seed + 1000)  # Different seed for env
    
    metrics = defaultdict(list)
    
    for episode_idx in range(num_rollouts):
        obs = env.reset()
        
        for step in range(rollout_length):
            obs_pred = model(obs)
            
            mse = ((obs - obs_pred) ** 2).mean()
            lpips = compute_lpips(obs, obs_pred)
            
            metrics[f'step_{step}_mse'].append(mse)
            metrics[f'step_{step}_lpips'].append(lpips)
    
    # Average over episodes
    summary = {k: np.mean(v) for k, v in metrics.items()}
    return summary
```

[[reproducibility seeds]] covers the seeding properly - need to fix worker seeds if using DataLoader, and set cudnn determinism.

## Config

Using tyro + dataclass for config, following [[hydra or dataclasses#Hydra]]. Tom kept getting lost in Hydra YAML hierachies so we switched.

```python
@dataclass
class EvalConfig:
    checkpoint_path: str
    env_name: str = "FetchPush-v1"
    num_seeds: int = 5
    num_rollouts_per_seed: int = 32
    rollout_length: int = 50
    device: str = "cuda"
    wandb_project: str = "world-models"
    wandb_entity: str = "lab-team"
    
    # Optional: override specific random seeds
    seeds: list[int] | None = None
```

Run like:

```bash
python eval.py \
  checkpoint_path=outputs/run_20250114_xyz/model.pt \
  env_name=FetchPickAndPlace-v1 \
  num_seeds=5
```

Results get logged automatically to wandb. Can then use [[wandb sweeps]] to eval many checkpoints in parallel over slurm.

- [x] Basic eval loop working for FetchPush
- [ ] LPIPS feature extractor caching (currently reloading every run - slow)
- [ ] Contact event logging (gripper touch detection)
- [x] Per-step wandb charts
- [ ] Headless rendering for video logging - see [[MuJoCo headless rendering]]

## Open questions

Should we log actual predicted images for a few trajectories, or just metrics? Video logging is expensive but helpful for debugging divergence. Maybe subsample to 1 in 20 rollouts.

The 50-step horizon is somewhat arbitrary. Could add a sweep over rollout_length to see how error curves differ. This would pair nicely with [[world model rollout drift]] analysis.

Do we eval on the same action sequences used during training, or fresh random actions? Fresh actions are more realistic but harder to control. Current plan: sample actions from the same distribution the policy saw, just on held-out episodes.

Scheduled sampling vs. auto-regressive - if we're doing open-loop, we feed ground truth observations, not predictions. But should we also eval the auto-regressive case (feed predictions back in)? That's different and much harder. Maybe separate script for that.
