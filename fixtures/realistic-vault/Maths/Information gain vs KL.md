---
id: wvxxreqqvy
tags:
  - maths/probability
---

# Information gain vs KL

Information gain in active sensing is just [[KL divergence]] between posterior and prior. When we pick the next probe to maximize expected information gain, we're picking actions that maximize expected [[KL divergence]]. Related to [[Mutual information]] as an exploration bonus in planning.

For the soft gripper: using [[Uncertainty from ensembles]] to drive probe selection is cheaper than proper Bayesian inference but the heads learn correlated modes. Need to think about whether that matters for the exploration signal.
