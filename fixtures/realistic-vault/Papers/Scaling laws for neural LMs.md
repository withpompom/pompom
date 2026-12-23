---
id: ns96tvqmpg
tags:
  - paper
authors: Kaplan et al.
year: 2020
venue: arXiv
read: 2024-09-01
---

# Scaling laws for neural LMs

## Summary

Kaplan et al. showed that language model loss follows power law relationships with model size N, dataset size D, and compute budget C. The key finding: you can trade off between these three - a smaller model trained on more data can match a larger model trained on less, but compute-optimal scaling suggests roughly equal allocation. Trained on token prediction so the signal is dense and measurable. Clean, reproducible, general.

## The curves

The empirical scaling law is roughly:

$$L(N, D) = E + \frac{A}{N^\alpha} + \frac{B}{D^\beta}$$

where $\alpha \approx 0.07$ and $\beta \approx 0.16$. Both are shallow - you need exponentially more data or parameters for linear loss improvements. But the key is the relationship holds across orders of magnitude. Compute-optimal allocation means $N$ and $D$ should scale together; compute budget should split roughly evenly between them.

The power law is empirical, not derived from first principles. Nobody really knows *why* it holds. But it does, consistently.

## Robotics analogue

Do we have anything similar for manipulation? Not really. Our learned world models improve with data - obviously - but we don't have clean scaling curves. Part of the problem: labels are expensive, environments are diverse, tasks are few. Language models have trillions of tokens. We have thousands of trajectories.

[[Open X-Embodiment]] is interesting partly because it asks this question: pool data from many robots, train once. Does RT-1-X performance scale predictably with dataset size? Seems to improve by ~50% but hard to disentangle from architectural changes.

For our soft gripper project - we should think about this. How much data do we actually need? Is there a regime where we're compute-bottlenecked vs data-bottlenecked? Right now everything is anecdotal. Collecting more robot data is expensive. If we knew the scaling exponent, we could at least budget intelligently.

Worth revisiting once we have a few thousand trajectories. Maybe there's a paper there.
