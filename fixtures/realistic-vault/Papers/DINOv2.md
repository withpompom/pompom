---
id: b96qgqnymj
authors: Oquab et al.
year: 2023
venue: TMLR
read: 2024-12-12
---

# DINOv2

## Summary

Self-supervised ViT features from Metazen's DINOv2 that generalize surprisingly well without finetuning. Trained on 142M images with knowledge distillation from teacher model. The frozen features work for depth estimation, semantic segmentation, instance segmentation, and surface normal prediction. Better than [[CLIP]] for dense prediction tasks because it's trained on raw images rather than image-text pairs, so the spatial structure is preserved. ViT-B gives good balance of speed and quality for us.

#paper #research/robot-learning

## Why frozen features

The paper's main insight: don't need to finetune on downstream tasks at all. Just extract the ViT features and train a linear probe or small decoder head on top. This is computationally cheap and the representations are already so general that they transfer well. Compared to [[I-JEPA]], DINOv2 uses the full image and relies on distillation rather than masked prediction, but achieves similar robustness. The frozen approach means we can swap encoders easily without retraining everything, which is useful for ablations.

The features are dense (spatial grid from the transformer), not just a global embedding, so they work naturally for per-pixel tasks.

## Our use

Tom is using DINOv2-ViT-B as the vision backbone for the tactile-vision experiments. He extracts frozen features from RGB images and concatenates them with tactile sensor readings, then trains a small fusion network for grasp quality prediction. Works well enough that he hasn't needed to finetune the encoder yet.

We briefly considered [[Frozen encoder or end to end]] but the frozen approach is fast to iterate with. If performance plateaus we can try unfreezing with a small learning rate, but so far the features are doing the heavy lifting. Cuts training time roughly in half compared to end-to-end, which matters when running lots of experiments on the manipulator.

Worth keeping in mind for other vision tasks in the lab.
