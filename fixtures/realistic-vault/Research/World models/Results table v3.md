---
id: 48z06ycss1
status: active
project: World model paper
---

# Results table v3

## Table

| Model | Mean success (%) | Std | Notes |
|-------|------------------|-----|-------|
| RSSM | 71.2 | 3.1 | Recurrent baseline |
| Transformer | 78.1 | 4.7 | Seed 3 outlier at 69.4% |
| TD-MPC2 | 74.3 | 2.8 | Published baseline |

All figures over 5 seeds on the held-out pick-and-place eval set (200 episodes). Planning horizon 16 steps.

## Notes on the numbers

Transformer is solidly ahead, which matches what we saw in [[RSSM vs transformer dynamics]]. The difference is ~7% on success rate, which feels meaningful for this task. But seed 3 is weird - comes in at 69.4%, breaks the pattern. Need to check if it's a training instability or just variance. The other four seeds cluster nicely around 79-80%.

RSSM is more stable (lower std) and 3x cheaper to run, which still matters when we're doing multiple seeds and ablations. TD-MPC2 sits in the middle, which is fair - it's designed for different objectives anyway.

These numbers follow [[Eval protocol draft]] - 5 seeds, held-out episodes, success rate at 16-step horizon. We're also logging rollout error at 1/8/32 steps but haven't fully analysed that yet. Contact event accuracy metric still needs work.

## To rerun

- [x] RSSM baseline (all 5 seeds)
- [x] Transformer (all 5 seeds + investigating seed 3)
- [x] TD-MPC2 comparison
- [ ] Check seed 3 training logs for anomalies
- [ ] Pull rollout error curves from tensorboard
- [ ] Contact accuracy numbers (need to finish the metric first)

Plan: write up seed 3 investigation by Thursday. If it's just noise we push to paper 2 discussion. If it's reproducible, need to debug the transformer training. Then we can decide whether to build paper 1 on transformer or stick with RSSM for safety. Leaning toward transformer now but want the seed 3 thing cleared up first.

#research/world-models #research
