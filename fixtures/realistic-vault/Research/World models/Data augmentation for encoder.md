---
tags:
  - research/world-models/latent
status: done
---

## What I tried

Random shift (4-8 pixels) and colour jitter (brightness and saturation ±0.2) on the encoder input during training. The motivation is obvious - helps the model generalise to different viewing angles and lighting conditions. Also tested aggressive cropping (up to 25% of the frame) as it's commonly used in contrastive learning.

Shift works really well. Even small shifts force the encoder to learn spatial invariance without losing fine details. Colour jitter is basically noise - the network learns to ignore it within a few epochs. The aggressive crop is the problem: it destroys the subtle tactile information we need for delicate manipulation tasks. When we crop heavily, the model can't learn the pressure distribution patterns in the gripper deformation, which matters for tasks like inserting something into a tight space.

This relates to [[Frozen encoder or end to end]] - with a frozen pretrained encoder, augmentation becomes even more critical because you can't adapt to the task-specific details later. But we're going end to end with low learning rates, so the encoder can adjust if augmentation goes too far.

## Numbers

| Augmentation | Success rate | Force precision | Notes |
|---|---|---|---|
| Baseline (no aug) | 72% | 0.18 N | High variance |
| Shift only | 88% | 0.16 N | Best balance |
| Shift + colour jitter | 87% | 0.17 N | Jitter adds noise |
| Shift + heavy crop | 64% | 0.24 N | Loses contact info |
| All three | 65% | 0.25 N | Worse than baseline |

The precision numbers are standard deviation across 20 trials. Heavy crop consistently hurts fine contact details - we're dropping it.

## Keep or drop

Keep: random shift (4-6 pixels), standard colour jitter as regularisation only.
Drop: aggressive crop entirely. The spatial structure matters too much for manipulation.

#research/world-models/latent

Need to talk to Priya about whether we should add geometric augmentations (rotation, shear) - those might be more task-relevant than colour anyway.
