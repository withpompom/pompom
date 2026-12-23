---
status: active
---

## Before training

Check the data pipeline first. Always. Load a sample batch and print shapes, dtypes, and a few values. Look for NaNs, Infs, or wild outliers. I once had an entire batch of actions that were 100x larger than they should be because normalisation stats came from the wrong split.

- [ ] data loader returns correct shapes: (batch, time, features)
- [ ] action range makes sense (usually [-1, 1] after normalisation)
- [ ] observation stats computed on *training* data only
- [ ] no data leakage between train/val/test

Run the overfit-one-batch test. Take a single batch, train for 100 steps, loss should drop to near zero. If it doesn't, something is fundamentally broken in the model or loss computation before you waste 12 hours on a full run.

Normalise observations and actions. I know this sounds obvious but I have definitely trained a model where image observations went into one encoder and raw action values (0-255 range) into another. The action branch learned nothing useful.

Check action alignment. If the data is (obs_t, action_t, obs_t+1), make sure the model predicts obs_t+1 from (obs_t, action_t), not from (obs_t, action_t+1). Off-by-one errors are invisible until you try to do planning.

## First 1k steps

The KL term will probably do something weird. Set it to 0 initially and just train the reconstruction. If that works, slowly bring KL up. Use a warmup schedule or free bits, do not just slam beta=1.0 from step 0.

Watch the learning rate schedule. Honestly just use a simple schedule: warmup for 5k steps, then cosine decay or constant. Do not skip the warmup, I have watched this cause NaNs at step 40k on what seemed like a stable run - see [[Run 14 diverged|run 14 diverged]].

Check gradient norms. If they are exploding or dying, clip them or adjust the learning rate. If the model converges to a bad local minimum in the first 1k steps, it usually stays there.

- [x] warmup schedule is actually applied
- [ ] KL not blowing up
- [ ] gradient norms in reasonable range (0.1 to 10 typically)

## Loss looks strange

Decompose the loss. Print reconstruction loss, KL divergence, and any other terms separately at regular intervals. A single loss number tells you almost nothing.

If reconstruction loss is stuck high, the model probably cannot represent the observations well. Try a larger latent dim, a better encoder, or simpler observations (like lower resolution).

If KL is zero or near-zero, either the posterior has collapsed or your free bits threshold is too high. Look at the posterior variance - if it is close to 1.0 everywhere, fine, the prior and posterior are aligned. If it is close to 0, read [[Representation collapse#Things I tried]].

If KL is growing without bound, you have a posterior that is learning to ignore the observation. This happened in 训练不收敛排查 - the checklist includes stops for KL blowup specifically.

Look at the raw values in the loss computation. Once I had a broadcasting error where the KL was being summed over batch and time instead of averaged, so it scaled with sequence length and completely drowned out reconstruction.

## Rollouts look strange

Generate rollouts on the validation set. Sample a trajectory, feed observations and ground-truth actions, compare predicted obs with actual obs. If prediction error grows steadily over a few steps, that is normal. If it explodes immediately or oscillates wildly, something is wrong.

Check that you are feeding the model the right inputs. Predicted obs from previous step vs ground truth obs? It matters. If you are doing open-loop rollouts with predicted observations, error compounds; if using ground-truth observations, the model looks better than it actually is but at least you can debug the dynamics.

- [ ] sample a few rollouts manually and inspect them
- [ ] error stays reasonable over 10-20 steps
- [ ] no NaNs or huge discontinuities

If rollouts look OK but planning fails, the issue is probably in how you are using the model for planning (action sampling, CEM setup, etc), not the model itself. #research/world-models/runs

## Mistakes I have made

Forgot to detach the encoder when computing dynamics loss. The gradients went in both directions and everything converged to a useless local minimum.

Used raw pixel values (0-255) instead of normalised observations in one branch of the model. It learned to ignore that branch because the gradients were too small.

Left the model in train mode during validation. Batch norm and dropout gave different statistics, validation loss looked unrealistically good.

Implemented action normalisation at inference time but not in the training pipeline. The model learned one scaling but got fed another at test time. Off-by-one frame indexing cost me two days once.

Mixed up the order of operations in a recurrent model and had the latent sample happening after the step instead of before. The model technically worked but learned garbage dynamics. #todo

Train a model and realise halfway through that the observation normalisation stats were computed including the test set. Not ideal, though less catastrophic than I feared.

See also: [[训练不收敛排查]]
