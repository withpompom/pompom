---
tags:
  - research
  - todo
status: draft
project: Paper 2
---

# Ablation table template

Need to lock down the ablation format for Paper 2 before running the full experimental grid. Going to test components of the contact-aware auxiliary loss and see which pieces actually matter.

## Columns

Success rate (%), FVD on held-out test rollouts, mean absolute rollout error in latent space, number of seeds (should be consistent with [[Results table v3]]). Also planning to add wall-clock training time per seed since reproducibility matters.

FVD is the main metric we care about - measures perceptual quality of predictions. Rollout error is more of a sanity check; if that's high but FVD is low, the model's learning something useful even if the latents drift. Success is what matters for the real gripper tasks in [[Paper 2 outline]], so that goes first.

## Rows to include

- [ ] Full model (contact loss + auxiliary reconstruction + state regulariser)
- [x] Remove contact loss term entirely
- [ ] Remove auxiliary reconstruction (just state regulariser)
- [x] Remove state regulariser (contact + auxiliary only)
- [ ] Halve the contact loss weight (0.5x vs 1x)
- [ ] Double the contact loss weight (2x)
- [ ] Baseline RSSM (no contact-aware components)

The baseline should use the same training setup otherwise. Need to be careful about seed selection - Wei mentioned last week that some random inits just converge badly, so using the same 5 seeds across all ablations is important for fair comparison.

## Formatting

Keep rows sorted by ablation severity: full model first, then single removals, then hyperparameter sweeps, then baseline. Columns in order: success, FVD, rollout error, seeds.

Highlight the full model row in bold. Any results within 1 std of the best get a note; if something completely tanks (>10% drop in success), flag it. Use ,  for not-yet-run experiments.

#research

- [x] Check if Wei has the contact loss code ready
- [ ] Run pilot on 2 seeds to check the setup works
- [ ] Schedule cluster time for full ablation (probably 2-3 weeks)
