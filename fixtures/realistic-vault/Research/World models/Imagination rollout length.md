---
status: active
project: World models
---

# Imagination rollout length

## Setup

Running RSSM rollouts at different imagination horizons to see where the model starts to degrade. Been comparing 15, 30 and 50 steps on reacher task. Want to understand the practical limits before we feed these into the policy learning phase. The usual suspects: error compounding, posterior collapse, whether the latent can actually hold pose information that long.

Used the same checkpoint for all three, just unrolled with open-loop sampling. 100 trajectory rollouts per horizon.

## What I saw

| Horizon | Mean return | Std | Latent quality at end |
|---------|-------------|-----|----------------------|
| 15 steps | 412 | 68 | Clean |
| 30 steps | 468 | 94 | Slight drift |
| 50 steps | 487 | 112 | Significant drift after ~35 |

The 50-step version gets better returns overall, which is interesting. But the latent really starts wandering after step 35. Watching the reconstructions, the gripper position becomes fuzzy - like the model hasn't learned to maintain that information reliably in the latent space. This ties into [[Why does rollout drift]]: posterior-prior mismatch building up, plus the gripper pose just isn't represented well enough.

It's frustrating because the policy would theoretically benefit from longer horizons (cf. [[Planning horizon sweep]], where we saw the transformer peaked at 12 steps). But there's clearly a wall around 35-40 steps where the RSSM just can't hold it together. #research/world-models/latent

## Decision

Going with 30 steps as the default for now. Gives us the return boost without the ugly latent degradation. Could maybe push to 35 if we're careful. Need to investigate whether better gripper representation in the latent (maybe auxiliary loss?) would let us go longer. Also worth checking if the posterior helps at all in the policy training loop - might matter less if we're planning with the prior only anyway.
