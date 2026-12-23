---
tags:
  - code/pytorch
  - code/python
---

# world model rollout drift

## Setup

Running latent rollouts of the dynamics model with teacher forcing up to 32 steps, then switching to open-loop (model predictions fed back as input). The setup is basically: encode observation, predict next latent state, decode to image, repeat. Using JAX with [[JAX vmap and jit]] to batch rollouts efficiently.

Current model: 128-dim latent, trained on 200k transitions from manipulation demos. The encoder is a standard conv net, decoder is transposed conv. Dynamics model is a 2-layer MLP in latent space, conditioned on action. No explicit object tracking or pose estimates - just raw latents.

The gripper soft actuator makes this hard. The latent has to represent finger contact geometry and pressure state, which changes slowly but is crucial for next-step predictions. Suspect this is under-represented given the latent size.

- [x] Baseline: single-step loss only
- [ ] Multi-step loss with decay weighting
- [ ] Scheduled sampling (teacher forcing gradually replaced by model predictions)

## Observations

After about 15 open-loop steps, rollout quality collapses. Predicted images become blurry, lose fine details (fingertip contact, object edges). By step 20 most rollouts are unrecognizable. This is consistent across different random seeds and data splits.

Teacher-forced rollouts (ground truth at each step) stay clean all 32 steps, so the decoder and encoder are not the bottleneck. The problem is in the dynamics model diverging from the true latent trajectory.

Ran [[wandb sweeps]] over learning rate (1e-4 to 1e-3) and batch size (32 to 256). Learning rate doesn't help much - higher rates make training noisier, lower rates just slow convergence. Batch size has almost no effect on rollout horizon before drift.

Early steps (1-5) are almost perfect. Steps 6-10 start showing minor artifacts. Steps 11-15 are noticeably soft. After 15, it's gone. This suggests the error compounds in a non-linear way.

Theory from [[Why does rollout drift]]: compounding error in latent space, posterior collapse (model ignores parts of latent space during training), and the gripper dynamics being poorly captured. The latent probably needs explicit routing for contact state.

## Multi-step loss

Single-step loss: 
$$L_1 = \mathbb{E}_{s,a} \left[ \left\| z_{t+1} - f(z_t, a_t) \right\|^2 \right]$$

This optimizes one-step accuracy but does nothing about drift over sequences. Switched to multi-step loss:

$$L_K = \sum_{k=1}^{K} w_k \cdot \mathbb{E}_{s,a} \left[ \left\| z_{t+k} - f^k(z_t, a_{t:t+k}) \right\|^2 \right]$$

where $f^k$ denotes rolling out $k$ times, and $w_k$ is a weight decay. Tried:
- Uniform: $w_k = 1$ for all $k$. Training is unstable, loss oscillates wildly. Model predicts step 1-2 okay but sacrifices longer horizons.
- Linear: $w_k = (K - k) / K$. Slightly better. Step 15 error drops from 0.18 to 0.15 in latent MSE.
- Exponential: $w_k = \lambda^{k-1}$ with $\lambda = 0.8$. Heavy weighting on early steps. Similar to linear in practice.

See [[Multi-step loss weighting]] for detailed sweep results. Linear weighting gives lowest 32-step error (0.21 latent MSE) but noisier training curves.

One issue: multi-step loss is expensive. Every backward pass requires computing $K$ forward passes through the dynamics, and with [[JAX vmap and jit]] this means larger computation graphs. With $K=16$ and batch size 64, training is 2.5x slower. I've been running with $K=8$ as a compromise.

## Next experiments

**Scheduled sampling.** Start training with teacher forcing (always use ground truth latent at step $t$), then gradually introduce model predictions. Schedule: use model prediction with probability $\epsilon_i = i / n\_epochs$, where $i$ is current epoch. This lets the model learn stable single-step dynamics first, then adapt to open-loop.

```python
# pseudo-code for scheduled sampling loop
for epoch in range(n_epochs):
    eps = epoch / n_epochs  # 0 to 1
    for batch in train_loader:
        z_t = encode(batch['obs_t'])
        loss = 0
        for step in range(K):
            z_pred = dynamics(z_t, batch['action_t+step'])
            # use ground truth or prediction
            if np.random.rand() < eps:
                z_t = z_pred  # open-loop
            else:
                z_t = batch['latent_t+step+1']  # teacher forcing
            loss += mse(z_pred, batch['latent_t+step+1'])
        loss.backward()
```

- [ ] Implement scheduled sampling, $\epsilon$ linear from 0 to 1 over 50 epochs
- [ ] Try with $K=16$, linear weighting
- [ ] Log rollout visualization every 5 epochs to wandb
- [ ] Test on held-out trajectories from new contact configurations

Also considering: latent space regularization (KL to prior?), or adding an auxiliary head to predict contact state explicitly. But first let's see if scheduled sampling helps.
