---
tags:
  - paper
  - research/world-models
  - paper/to-reread
authors: Bardes et al.
year: 2024
venue: arXiv
read: 2025-01-19
---

# V-JEPA

## Summary

V-JEPA (Masked Autoencoder for Video Self-Supervised Learning) is LeCun's group's extension of [[I-JEPA]] to video. The core idea: mask out spatio-temporal regions in a video and train a predictor to reconstruct the frozen features of those masked regions from the visible context, all in feature space rather than pixel space. It's a neat bit of self-supervised learning - no labels, no contrastive negatives, just predicting what the encoder *would* say about the occluded parts.

The paper shows it learns useful spatiotemporal structure and works reasonably well for downstream tasks like action recognition. Performance is decent on UCF101, HMDB51, and similar benchmarks. They also show some transfer to other datasets. It sits nicely between the image-only [[I-JEPA]] and the full generative approach of something like Sora, which tries to generate pixels directly.

## Method

The architecture is fairly straightforward. They use a ViT encoder (frozen during training, as in I-JEPA) that processes video clips. During pretraining, they randomly mask out contiguous spatio-temporal blocks - both spatial patches and temporal frames. A separate predictor network (much smaller, not frozen) sees the unmasked regions and tries to predict what the frozen encoder outputs for the masked regions.

The loss is simple: MSE in feature space. No reconstruction of pixels, no contrastive loss. Just: given context features, predict the masked-out features.

They use 3D patch embeddings to keep temporal structure. The predictor gets positional embeddings for both space and time, so it can infer what *should* be there based on motion and spatial relationships.

They train on video datasets like K400 (Kinetics-400) with standard pretraining recipes - large batch, long schedules. Then they fine-tune or linearize for classification tasks.

## What I liked

- [ ] Read the actual ablations on masking strategies carefully

The feature-space prediction is elegant. Pixel-level reconstruction ties you to low-level details (lighting, exact appearance) that don't matter for control or understanding motion. Feature-level keeps the "semantic content" but discards the rendering problem. This aligns with [[LeCun path paper]] - you don't need photorealism, you need a usable latent dynamics.

The spatio-temporal masking feels right. Motion is about change over time, so the model has to learn *dynamics* to infer what happens in occluded frames. That's different from just predicting static structure.

Transfer to downstream tasks is respectable without task-specific tuning. Suggests the learned features capture something general about video.

- [x] Check if they report backbone frozen vs fine-tuned results

They do - frozen features are already useful, fine-tuning helps a bit. That's the [[DINOv2]] pattern: self-supervised features are surprisingly good out of the box.

## Doubts

The big one for me: **does this actually learn contact dynamics?** My soft gripper works with tactile feedback and contact forces - very different from optical flow and object motion in videos. V-JEPA sees RGB, learns to predict where things move, maybe learns occlusions. But contact is *mechanical* - deformation, slip, compliance, force feedback. You can't see that from video alone.

> [!warning]
> Kinetics-400 videos are mostly human actions with rigid bodies. Almost no contact manipulation like we care about. The model might not even see meaningful contact events at training time.

Another concern: the frozen backbone. They show [[I-JEPA]] features work well frozen for depth and segmentation ([[DINOv2]] also does this). But frozen features might not capture the *dynamics* you need for prediction. A feature that works for "what object is this" might miss "how does this deform when I push it." Masking and predicting in that frozen space might be predicting the wrong thing.

Also: they don't compare directly against generative baselines on the same downstream tasks. How does feature-space prediction compare to learning a pixel-level dynamics model? Is the frozen feature space actually *better* for control, or just cheaper to train?

- [ ] Check their comparison to video diffusion models if it exists

And [[Is Sora a world model]] makes me skeptical of any large video model here - just because something predicts video plausibly doesn't mean it's learned a model that supports manipulation planning.

## Relation to LeCun's proposal

This is meant to be a concrete instantiation of [[LeCun path paper]] - the JEPA family. Not learning to generate pixels (which LeCun argues is wasteful), but learning to predict in a learned representation space. Masked prediction as the training signal. Hierarchical, plan-based models as the goal.

V-JEPA is the video version, following the same philosophy. It's more grounded than the position paper's arguments - they actually show it works at scale on real video. But it's still mostly evaluation on recognition tasks, not control or planning.

## To try

- [ ] Run their pretrained model on our gripper video clips, see if the learned features correlate with contact state. Probably won't, but worth checking.
- [ ] If I do fine-tune on manipulation data, does it learn faster than training from scratch? That would suggest the pretraining captures *something* useful about object dynamics even if not contact-specific.
- [ ] Actually read [[LeCun path paper]] again carefully - V-JEPA might not fully answer his call for cost modules and hierarchical planning. Might just be a better pretraining method, not a world model for control.
- [ ] Talk to Priya about whether she's seen contact-aware video models. Probably not - most work is on scene understanding, not robotics.

Actually, maybe the right move is asking: can you fine-tune V-JEPA on robot data where we have force labels? Then the frozen features + dynamics could be part of a larger model that predicts force from appearance. That's more tractable than hoping it learned contact from general video.
