---
id: vt2nbxspc4
tags:
  - paper
  - research/robot-learning
authors: Caron et al.
year: 2021
venue: ICCV
read: 2024-01-08
---

## Summary

Read the DINO paper properly this time (Caron et al.). Self-distillation approach: student ViT learns to match teacher ViT's output on the same image, but the teacher weights are updated as exponential moving average. No labels needed, no contrastive loss. Trained on ImageNet, produces remarkably clean semantic features. The method is elegant - the momentum teacher keeps things stable, prevents collapse. They show frozen DINO features work well for various downstream tasks without finetuning.

Core idea is that [[ViT]] already has the structure we need (patchified tokens, global context from self-attention), and DINO just teaches it to produce semantically meaningful representations through this self-distillation trick. No external supervision required.

## Attention maps are lovely

The attention maps from the final layer are genuinely impressive. They naturally segment objects without any explicit segmentation training. Put a dog on grass and the attention layer focuses on the dog, edge is clean. This is the "emergence without supervision" moment - nobody told the model "attend to the foreground object" and yet it does. Makes sense that attention heads learn to distinguish figure from ground early on.

Caron's visualisations show this really well. Different heads attend to different semantic parts - some track boundaries, some track texture regions. Could be useful for understanding what features the model actually cares about in our robot manipulation images.

## Use for robot images

Plan: freeze a DINO encoder and use its features as the backbone for our gripper dataset. Avoids training a ViT from scratch on small robot image data (we don't have ImageNet scale). The features should transfer reasonably well to gripper-object interactions since DINO learns general visual structure.

Then compare to [[DINOv2#Summary]] later - v2 is trained on even more data and supposedly more robust. But start with original DINO first, it's simpler to understand and debug. Tom's been using v2 for tactile-vision, good to know what he's seeing.
