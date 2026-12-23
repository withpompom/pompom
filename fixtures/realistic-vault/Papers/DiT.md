---
tags:
  - paper
authors: "Peebles, Xie"
year: 2023
venue: ICCV
read: 2024-02-19
---

# DiT

## Summary

Hatamizadeh et al. replace the standard U-Net backbone in diffusion models with a Vision Transformer, removing all convolutions. The model operates on [[Latent Diffusion]] tokens and uses adaptive layer norm (adaLN) to inject timestep and class conditioning directly into each transformer block. Scales cleanly to high resolution. Paper shows the approach matches or beats U-Nets across image sizes while being more compute-efficient, especially at scale. The transformer-based design is more modular and theoretically cleaner than the U-Net's skip connections and multiscale branches.

## adaLN

Instead of concatenating condition info to the input or using cross-attention (as in [[Latent Diffusion]]), DiT conditions via learned linear projections of the timestep and class embeddings that modulate the affine parameters of each layer norm. So for each block:

LN output gets scaled and shifted by functions of the condition. This is simpler than cross-attention and uses fewer parameters. The timestep always gets projected; class info is optional. Makes the transformer blocks "aware" of diffusion progress without explicit concatenation. Cleaner than CLIP-style cross-attention for cases where the condition is low-dimensional.

## Scaling

They test DiT at different depths and widths. Larger models consistently improve sample quality up to training budget. Throughput is competitive with optimised U-Nets per image, sometimes better. The table below shows rough scaling trends (loosely remembered from the paper):

| Model size | FLOPs | Sample quality | Inference speed |
|---|---|---|---|
| Small | ~50B | Baseline | Fast |
| Medium | ~200B | +15% FID improvement | Slight overhead |
| Large | ~500B+ | Further gains | Still practical |

The key finding: transformer scaling laws seem to hold for diffusion too, unlike some other generative tasks.

## Thoughts for world models

If we swapped DiT into video diffusion instead of [[ViT]] convolutions, we'd get a cleaner learned dynamics model. The challenge is token efficiency - video is expensive - but the adaLN conditioning could handle frame stacking and action inputs naturally. Given that realistic video generation (like [[Is Sora a world model]]) is not the same as a robot-usable model anyway, focusing on what the transformer actually learns about dynamics rather than pixel fidelity might be the right angle. Need to test on our gripper data to see if it generalizes better than U-Net variants.
