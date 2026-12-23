---
id: wca5zwh6zb
---

## Saturation

Most simulated benchmarks in manipulation are basically useless now. Success rates sit at 85-95% across different methods, which tells you nothing. The gap between a mediocre policy and a good one vanishes into noise. Metaworld, RLBench - they're all saturated. You can publish a paper claiming 91% vs 88% and call it an advance.

The problem is obvious: fixed initial states, limited object variation, no friction/dynamics noise. The sim-to-real gap gets papered over by not actually testing on anything real. We publish benchmarks and then immediately work around them instead of fixing them.

## Seeds and variance

Nobody reports confidence intervals. I've seen papers claim 87% success and bury in the appendix that they ran three seeds and got 92%, 84%, 79%. That's not a result - that's a lottery ticket. Most papers run a single seed or average over five without reporting std dev. It's sloppy.

[[LIBERO results]] showed exactly this problem: 82% on one task set, 61% on another, and the variance across seeds is huge until you run enough trials. We can't even talk about whether a method is better until we know the actual distribution.

> If your benchmark doesn't punish variance reporting, it will be hidden.

The community stopped caring about this when saturation made it convenient.

## What I would want instead

[[Eval protocol]] needs to be real constraints: diverse initial states, actual object placement variation, randomised dynamics, and a proper failure taxonomy so "fell off the table" isn't the same as "gripper closed on air". Run at least ten seeds, report quartiles, not just mean. Make it expensive enough that people can't run 50 different hyperparameters and pick the best seed.

Better: stop trusting sim. Build benchmarks around real robot data and actually deploy policies. Yes, it's slower. That's the point. Slow forces honesty.

#research #research/robot-learning
