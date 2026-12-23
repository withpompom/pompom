---
id: seymf0bw0h
---

# TD error 看起来不对

Curve flatlined after 50k steps - 肯定有问题. Check value head learning rate first, maybe it's being killed by the decay schedule. Also target network updates - verify the frequency and whether we're actually using the targets. Run through [[Debug checklist]] especially the normalisation part since that catches lr issues half the time. #research

Need to sanity-check by overfitting on one batch again before debugging further.
