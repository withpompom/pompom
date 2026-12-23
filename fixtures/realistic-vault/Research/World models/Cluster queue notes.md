---
id: qwwb02bc3f
tags:
  - research
---

# Cluster queue notes

## Queue rules

The LSF queue is a nightmare if you don't know the patterns. Standard daytime jobs (9-6) sit for hours. But submit after 6pm and short jobs (under 4 hours) usually start within 20 mins. For anything longer, either batch it or wait until late evening.

Array jobs are capped at 8 simultaneous tasks - learned this the hard way when Tom's hyperparameter sweep got throttled. Split larger sweeps into separate submissions.

GPU allocation: we get shared access to 4 A100s, which sounds better than it is. See [[Compute budget]] for monthly limits - basically means each transformer run (18 hours) eats a chunk, so we need to be strategic about what actually runs.

## Tricks

Submit short test runs during the day to check code, save the heavy compute for after hours. The queue is lighter around 2am but honestly that's not worth staying up for.

For deadline pressure - Marta can bump priority before paper submissions or reviews. Don't abuse this, but it exists. Talk to her if we're actually stuck.

```bash
bsub -q gpu -gpu "num=1:mode=exclusive_process" -W 4:00 \
  -J "model_test" -o logs/%J.log python train.py --config test_config.yaml
```

Set reasonable time limits on your jobs. The queue is kinder to realistic requests than ones that sit forever.

Keep a log somewhere of what actually runs and when - sounds tedious but it patterns pretty quickly. Tuesday and Thursday mornings are worst; Friday late afternoon clears out.

## Who to ask

Marta manages lab computing and knows all the queue quirks better than anyone. She also handles [[Compute budget]] allocations and can explain why a job got rejected.

Dr Okafor can escalate if there's a genuine bottleneck affecting lab progress, though he prefers you try the obvious tricks first.

Tom's been here longer and has war stories about queue disasters - useful for learning what not to do.
