---
id: 5bhmj2bhjn
status: done
---

# Learning rate warmup

## Problem

Early training had these nasty loss spikes in the first few thousand steps. The dynamics model would jump around, especially when KL started kicking in. Looked unstable and made it hard to tell if actual hyperparams were working or if we were just fighting the optimiser. Checked [[Debug checklist]] - normalisation was fine, data order fine - so suspected the learning rate schedule.

The encoder and dynamics have different optimal learning rates (encoder needs higher, dynamics needs to stay steadier). But ramping them up from zero helps both avoid those initial sharp gradients that send things off the rails.

## Fix

Added 1000 steps of linear warmup. Just increases learning rate linearly from near-zero to target over those first 1000 steps. Killed the spikes completely. Training is now smooth from step 0, which is... actually nice to see. Makes debug runs faster too because you're not wasting the first epoch on garbage.

This is different from [[Run 14 diverged]] where the schedule got corrupted after restart and blew up at 40k. Proper warmup from the start means fewer chances for things to go wrong later.

## Config

```yaml
optimizer:
  encoder_lr: 3e-4
  dynamics_lr: 1e-4
  warmup_steps: 1000
  warmup_type: linear
```

Keep the encoder LR higher because it needs to adapt quickly to whatever input distribution we're throwing at it. Dynamics model gets the lower rate because it's doing the harder job of predicting forward - one step wrong and it compounds. The warmup applies to both proportionally.

Checked this holds across a few runs now. No reason not to do it. #research
