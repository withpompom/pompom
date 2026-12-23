---
tags:
  - paper
  - research/world-models
  - paper/to-reread
authors: Rombach et al.
year: 2021
venue: CVPR 2022
read: 2024-11-02
---

# Latent Diffusion

## Summary

Working through Rombach et al.'s latent diffusion model paper. The core insight is dead simple: run diffusion in the compressed space of a learned autoencoder instead of pixel space. You train a VAE or similar [[VAE]] to map images down to a latent bottleneck, then diffuse there, then decode back up. Cuts compute by maybe 4-10x depending on compression ratio. The math is the same as [[DDPM]], just operating on $z$ instead of $x$.

This matters for us because video prediction and action conditioning (like in [[Diffusion Policy|diffusion Policy]]) would be prohibitively expensive in pixel space on our GPU cluster. Latent diffusion makes it at least plausible to try on hardware we have.

## Architecture

Two stages:

**Stage 1: Compression.** Train a VAE (or more recently, a simpler autoencoder with a discrete codebook) to learn $E: x \to z$ and $D: z \to x$. Rombach uses a KL-weighted ELBO like you'd expect. Latent dimension is typically $z \in \mathbb{R}^{4 \times 4 \times c}$ for 512×512 images, so you get 16x spatial compression and maybe 8x channel compression. The VAE posterior is tight enough that the reconstruction loss doesn't completely dominate the KL.

**Stage 2: Diffusion in latent space.** Once the encoder and decoder are frozen, you run the standard diffusion loop on $z$:

$$q(z_t | z_0) = \mathcal{N}(z_t; \sqrt{\bar{\alpha}_t} z_0, (1 - \bar{\alpha}_t) I)$$

and train a U-Net to predict the noise or the signal itself. Very standard. The paper calls this the "diffusion model" and shows it converges faster than diffusion in pixel space because the autoencoder has already removed high-frequency garbage.

**Cross-attention conditioning.** This is where the paper got clever for text-to-image. Instead of concatenating the conditioning signal to the noise channels (expensive), they project the condition (text embedding, or in our case maybe a robot state vector) into a key-value pair and cross-attend to it in the U-Net layers. So at each denoising step, the network can selectively attend to the relevant parts of the condition. For video with receding horizon like [[Diffusion Policy|diffusion Policy]], you'd embed the current image and robot state and let the network attend to both.

> [!note]
> The latent space is *not* interpretable or semantic. It's just whatever the VAE learns. You can't assume the diffusion is happening in a space where individual latent dims mean anything. Don't read too much into it.

## What I liked

- The compute savings are real. 16-20x fewer forward passes because you're in a smaller space, and fewer steps can work (50-100 instead of 1000). For video on 8-frame sequences this actually becomes tractable.
- Cross-attention is elegant. Much cleaner than early concatenation tricks. Means you can plug in different conditioning modalities without retraining.
- The paper is clear and the results are convincing (for COCO and CC12M at the time). Generated images look crisp.
- Very compatible with our existing understanding of [[DDPM]]. It's a wrapper, not a new algorithm.

## Doubts

- The VAE reconstruction is a bottleneck. If the autoencoder loses details (edges, fine texture), no amount of diffusion post-hoc gets them back. For gripper videos with thin grasping fingers, this worries me. You need to check reconstruction fidelity on your actual data domain.
- The paper doesn't really discuss failure modes. What happens when the VAE has high reconstruction error for out-of-distribution inputs? I'd guess the diffusion just learns to smooth over the VAE's artifacts.
- Cross-attention adds parameters and compute within the U-Net. Still cheaper overall, but not free. And the paper doesn't ablate how much conditioning helps vs. hurts the learning.
- I haven't seen good ablations on VAE architecture choices (bottleneck dim, KL weight, decoder depth). Feels like a lot of tuning was needed. For our use case I'd want to spend time here.

## Could we use this for the gripper camera

Maybe yes, if we're careful.

Our setup: 128×128 gripper RGB feed, want to predict next frame or action-conditioned next frame. 8 fps, so latency matters. We have one V100 and some consumer GPUs.

Pros:
- We can build a lightweight VAE on gripper data. The hands-on gripper region is high-contrast and relatively simple texturally, so a 4x-8x compression ratio should be achievable without losing the finger positions.
- Conditioning on robot state (joint angles, gripper width) is easy with cross-attention. Better than concatenating raw state vectors.
- Could train the VAE on unlabelled footage first (just reconstruction), then freeze it and diffuse with action labels. Doesn't require a huge paired dataset.

Cons:
- Gripper hands are thin structures. Lossy compression is risky. Would need to validate VAE reconstruction closely (SSIM, maybe optical flow on predicted frames).
- Haven't tested whether latent diffusion converges faster on our small gripper dataset. Our videos are short and repetitive, very different from COCO. Could be that [[Genie#限制]] applies here: the latent space learned might be biased toward certain interaction modes and struggle with novel grasps.
- Inference latency: even 50 steps at 128×128 in latent space is noticeable. For a real control loop with 30ms latency budget, might not fit.

Action: worth a small experiment with Tom. Train a VAE on a week's worth of gripper footage, check reconstruction on held-out test clips (eye-ball it, compute SSIM). If that looks good, run latent diffusion with action conditioning and compare to pixel-space baseline on a simple task. Expect it to be faster but maybe less precise. 

Also flag for Priya: cross-attention is becoming standard for conditioning now. If she's pushing on the gripper grasping project, latent diffusion is probably the next thing to benchmark against [[Diffusion Policy|diffusion Policy]].
