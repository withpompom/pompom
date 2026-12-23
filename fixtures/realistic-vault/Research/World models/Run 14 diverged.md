---
id: bkzfv14q31
tags:
  - research/world-models/runs
---

Run 14 diverged at step 40k, KL blew up to NaN. Pretty sure Marta's cluster restart dropped the lr warmup schedule - need to check the config file. See [[KL balancing]] and [[loss is NaN]] for the usual suspects, but this feels like a config issue not a numerics one.
