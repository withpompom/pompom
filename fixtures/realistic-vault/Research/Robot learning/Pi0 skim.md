---
tags:
  - research
  - research/robot-learning
---

## One paragraph summary

Pi0 from Physical Intelligence is a large vision-language-action model trained on a mixed dataset of real robot trajectories and simulation. It uses a flow matching action head instead of diffusion, which gives straighter paths through action space and fewer inference steps. The architecture is a frozen vision encoder, learned language embeddings, and a transformer that fuses everything before the action head. I've been reading through their paper because we want to know if a small lab can reproduce or adapt this kind of approach, but the reproducibility picture is murky - they don't say much about how to train it from scratch or handle domain shift.

## Architecture

Standard design: CLIP vision encoder (frozen), learned language embeddings, transformer layers for fusion. The key insight is that they keep the vision backbone frozen and only train the language and fusion layers. This is pragmatic - you get the benefit of large-scale vision pretraining without retraining it.

The transformer takes concatenated tokens from vision patches and language, then outputs action logits at each timestep. Nothing revolutionary, but solid. They use 8 or 16 frames of context, which is reasonable for manipulation - you need to see the hand trajectory and object state evolving.

One thing that caught my eye: they're not doing any task-specific architectural changes. Same backbone whether the robot is pushing a mug or folding towels. That's different from, say, building a separate gripper policy head for our soft gripper work. They're betting on scale and data diversity instead. For a small lab, that's less feasible.

## Action head

They replace the usual diffusion-based action head with [[Diffusion vs flow matching]]. The flow matching formulation is:

$$\dot{x}_t = v_\theta(x_t, t, c)$$

where $c$ is the conditioning (vision + language), $x_t$ is the action at time $t$, and $v_\theta$ is a learned velocity field. The idea is that you're learning a straight path from noise to the target action distribution, rather than gradually denoising like in diffusion. This means fewer sampling steps at inference - they report 4 to 8 steps instead of 50+.

The paper doesn't detail the flow matching loss much. I need to read [[pi0]] more carefully, or look up their actual repo if it's public. The practical upside is speed: inference is faster, which matters for real-time control. The downside is whether the learned flow is actually better, or whether diffusion was just overkill for action prediction. For our gripper, we have only five tasks, so even diffusion is probably fine. But flow matching is worth trying if we scale up.

## Data

They mix real robot data (from physical robots at different labs) with simulated data from NVIDIA Isaac and other simulators. The real data is maybe 30-40% of the total, the rest synthetic. This is a big bet on sim-to-real transfer via diversity - if your training set spans enough different embodiments and scenarios, the model learns something general that works on new robots.

The real data includes laundry folding, which is their canonical hard task. They show it generalises to new instances of clothing, new table setups. That's impressive. But they also train on lots of simple push-and-place tasks in simulation, which probably helps the model learn basic manipulation primitives.

One concern: they don't report how much of each real dataset they use. Are they weighting by embodiment type? By task difficulty? This matters because [[Benchmarks I do not trust]] often show that small changes to data weighting or augmentation cause big swings in reported success rates. Without knowing their exact recipe, you can't reproduce it.

## What we could borrow

The architecture is modular enough to adapt. We could:
- Keep a frozen vision encoder (we have access to good pretrained models now)
- Train language embeddings for our five tasks, though [[Language conditioning]] is still questionable at this scale
- Replace the action head with flow matching and compare it to diffusion on our existing dataset
- Use their data mixing idea loosely - synthetic data for common behaviors, real data for edge cases

The transformer fusion is straightforward to implement. Nothing proprietary.

## Doubts

**Reproducibility.** The paper reads like a poster for their model rather than a recipe. They show results on many tasks but don't publish code or weights (as far as I know). Training a model this size requires infrastructure most labs don't have - they were probably using Physical Intelligence's compute. If you want to retrain on your own data, you're guessing at hyperparameters.

**Cross-embodiment pretraining.** This only works if the data diversity is real. If you're mixing datasets from different labs, you get task and observation distribution shift on top of embodiment shift. They assume the transformer is powerful enough to abstract over all of it. But our lab doesn't have access to a dozen different robot types, so we'd be starting from their pretrained model, not training from scratch. That's different.

**Generalization claims.** They show generalization within task families (new cloth instances, new table configurations), but they don't test on truly novel tasks or morphologies. Laundry folding is hard, but it's still in their training distribution conceptually. For our soft gripper, generalization is our main goal, but we have much less data to work with.

**Action space.** They work with 7-DoF Franka arms mostly. Our gripper is different - lower DoF, different dynamics. Whether flow matching or diffusion, the action head needs to match your hardware. That's a retraining job, not transfer.

I think the ideas are solid but the execution is behind a lab we can't replicate. Worth reading pi0 closely and trying flow matching on our own dataset. But don't expect to download a checkpoint and fine-tune - that's not how this paper works.
