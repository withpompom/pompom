---
id: 6cx7xzr2cg
authors: van den Oord et al.
year: 2018
venue: arXiv
read: 2023-11-20
---

# CPC

## What it does

Contrastive Predictive Coding learns representations by predicting future latent codes from past context. Van den Oord et al. train an autoencoder first, then learn a model that predicts $z_{t+k} = encode(x_{t+k})$ conditioned on $z_{\leq t}$. The key insight is that you don't need pixel-level reconstruction; abstract representation matching is enough. #paper

The loss function makes this work elegantly by contrasting the true future representation against negatives from other time steps.

## InfoNCE

The contrastive loss is:

$$\mathcal{L} = -\mathbb{E}_{x} \left[ \log \frac{\exp(f(x_t, x_{t+k}))}{\sum_{x_j} \exp(f(x_t, x_j))} \right]$$

where $f$ is a bilinear similarity and negatives are drawn from the batch. This is mathematically clean and avoids the need for complex reconstructions. Similar ideas appear in [[SimCLR]] (though at batch sizes we can't afford, 4096 on our single GPU is fantasy) and [[I-JEPA]] takes it further by predicting masked regions instead of time.

## Why I care

The approach is elegant but I'm worried for our gripper work. We need to track fine contact details - pressure distribution, slip onset, finger curvature changes. These are often high-frequency, subtle signals. Predicting only in latent space risks losing them. A learned code trained on coarse dynamics might compress away the very tactile information we need for stable manipulation. 

Reconstruction-based methods like VAEs force you to keep enough detail to rebuild the input. CPC and its cousins don't. For vision-only world models it's probably fine - you can learn good features without pixel accuracy. But for contact-rich manipulation? I need to test empirically whether our soft gripper's feedback stays recoverable after compression. Might need a hybrid: latent prediction for dynamics but reconstruction loss on contact signals specifically. #research/world-models
