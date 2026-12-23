---
authors: Hoffmann et al.
year: 2022
venue: NeurIPS
read: 2025-03-14
---

# Chinchilla

## Summary

Chinchilla (Hoffmann et al., 2022) argues that compute-optimal LLM training requires roughly equal scaling of model size and training tokens - about 20 tokens per parameter. This flips the intuition from earlier work: if you have a compute budget, you shouldn't go as wide as possible. Instead, train a smaller model on more data.

The paper is tight and practical. They derive the optimal ratio from empirical scaling laws, then verify it by training Chinchilla-70B on 1.4T tokens and comparing to Gopher (280B params, 300B tokens). Chinchilla wins on most benchmarks despite being 4x smaller. The implication: we've been undertrained on our models. #paper

## Difference from Kaplan

[[Scaling laws for neural LMs]] established power-law relationships between compute, parameters, and data, but the Kaplan team didn't push hard on the allocation question. They showed diminishing returns everywhere, but didn't optimize the frontier.

Chinchilla's contribution is the ratio. Kaplan's law-derived optimal allocation suggested parameters should scale faster than data - you'd go very wide and relatively undertrain. Chinchilla says no: the exponents are close enough that equal scaling is better. $N \propto C^{\alpha}$ and $D \propto C^{\alpha}$ with $\alpha \approx 0.5$.

It matters because compute is usually the constraint. Getting the ratio wrong wastes half your budget.

## Robotics analogue

This is the question I can't answer yet. [[GPT-3 few-shot]] works because scale lets you do in-context learning - massive parameters + massive tokens enable this weird emergent property. But robotics doesn't have an equivalent currency. What is our "compute"? Wall-clock training time? Robot-hours? Simulation steps?

And what scales with what? If I train a gripper model, is the analogue to parameters the latent dimension? The gripper geometry? Do I scale data collection alongside? Chinchilla says 20 tokens per parameter, but I don't have a Chinchilla for robots yet. The [[Bitter lesson]] probably applies - raw scale matters - but I don't know how to measure or allocate it.

Need to think about this more. Maybe ask Priya.
