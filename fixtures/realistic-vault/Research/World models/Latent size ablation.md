---
tags:
  - research/world-models/latent
  - research
status: active
project: Paper 2
---

## Question

Does latent dimensionality matter for the world model, and if so what's the right size? The soft gripper work needs a model that's compact enough to run on-robot but expressive enough to capture the task dynamics. We've been training at 128 dims mostly by convention. Time to actually measure this.

## Setup

Swept latent size across [32, 64, 128, 256] with 3 seeds each on the manipulation benchmark (pushing, grasping, reaching on the UR5). Same architecture otherwise: RSSM backbone, 4-layer decoder, 2M steps per run. Metrics: reconstruction loss, KL divergence, and gripper success rate on held-out test tasks.

Training on our usual setup: A100, 18 hours per seed. [[Compute budget]] was tight but Marta managed the queue well enough to get all 12 runs done in a week. Batch size 64, learning rate 1e-4 with cosine annealing.

| Latent dim | Recon loss (val) | KL div | Success % | Collapse? |
|---|---|---|---|---|
| 32 | 0.0847 | 0.31 | 71.2 | No |
| 64 | 0.0614 | 0.48 | 78.1 | No |
| 128 | 0.0512 | 0.61 | 81.4 | No |
| 256 | 0.0588 | 0.08 | 79.7 | Yes |

## Results

128 is clearly the sweet spot. Both 64 and 128 train cleanly, but 128 wins on reconstruction (0.051 vs 0.061) and task performance (81.4% vs 78.1%). The KL values look reasonable across all three. Variance over seeds is low (±2% on success rate for 128), so the results feel solid.

32 dims is undershooting. The model underfits - you can see it in the reconstruction loss staying high and success dropping to 71%. It's learning something but clearly information-bottlenecked.

64 dims is usable, actually. It's only about 3% worse than 128 on the task. If we really needed to squeeze memory, 64 would be defensible. But no reason to do that yet.

256 dims blew up. See [[Representation collapse]]. The KL collapsed to 0.08 - the posterior barely left the prior. The decoder basically ignored the latent and just memorised the output distribution. Weird because the reconstruction loss is slightly worse than 128, not better, so it's not like the extra dims bought us anything.

## Collapse at 256

This was annoying. First thought was the usual suspects: free bits, KL warmup, maybe a gradient flow issue. Tried beta-annealing (linear warmup over 50k steps) and free bits at 0.5 nats. Neither helped. The KL just drifted to zero by step 500k.

The actual problem turned out to be something Priya spotted: with 256 dims the initialisation variance was too small. We initialise the latent distribution N(0, I), and with high dim the effective "prior mass" gets concentrated in a smaller volume. The posterior had nowhere to go initially and got stuck there. Scaling the posterior std by sqrt(dim / 128) fixed it. Hacky but it works.

After the fix, 256 trained cleanly. KL 0.65, no collapse. But still didn't outperform 128 - success rate ~79.7%, worse than 128's 81.4%. And memory usage went up 1.4x (about 8GB per seed instead of 5.8GB). For no benefit. So why bother.

## Next steps

- [x] Finish 256 retraining with the variance fix
- [x] Log everything to wandb properly
- [ ] Interpolate between 128 and 256 to see if there's a peak (unlikely but worth a night's compute)
- [ ] Measure actual on-robot inference latency at 128 vs 64 before committing
- [ ] Update [[Results table v3]] with these numbers
- [ ] Write this up for the paper Methods section

Going to recommend 128 to Dr Okafor. It's not a huge win over 64, but it's consistent and we have good ablation evidence. The collapse at 256 is interesting for the representation learning story - maybe worth a footnote about initialisation, actually. Sam says this is the kind of thing people always discover but never write about. Fair point.

Need to think about whether this generalises to other tasks or if it's specific to the gripper dynamics. Probably task-dependent to some degree. But we don't have time for a full sweep across domains right now.
