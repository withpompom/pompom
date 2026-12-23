---
authors: Brohan et al.
year: 2023
venue: CoRL
read: 2024-09-30
---

# RT-2

## Summary

Google's RT-2 is a vision-language-action model that treats robot control as a language problem. The key insight: tokenize actions as if they were text tokens, then use a large vision-language model (VLM) backbone to predict action sequences autoregressively. They train on 55k trajectories collected across multiple robot arms and use standard language model scaling + vision transformer encoders. The results are impressive in some ways, frustrating in others.

The model learns to do pick-and-place, pushing, wiping. It generalizes to novel objects and scenes. But the control frequency is glacially slow - 1 Hz or sometimes lower - which feels like a hard constraint they haven't solved. Still, this is probably the most cited work in the space right now, so worth understanding properly.

## Action tokenization

The clever part. Instead of predicting continuous 7D joint angles or 6D end-effector poses, RT-2 discretizes the action space into a vocabulary. Each action is a token: "gripper_open", "move_up_2cm", "rotate_wrist_ccw", etc. Then the VLM predicts the next action token given the image and history.

This connects to [[RT-1]], which also tokenized actions but used a smaller architecture (EfficientNet + FiLM, no language model). RT-2 is basically RT-1 but bigger and with a pre-trained VLM backbone instead of training from scratch.

The vocabulary design matters. They use a combination of discrete gripper states (open/closed) and binned continuous actions (e.g. arm_x in ranges: -30cm, -20cm, ..., +30cm). This is reasonable but feels ad-hoc. No principled way to choose bin widths or which actions to include.

| Aspect | RT-1 | RT-2 |
|--------|------|------|
| Backbone | EfficientNet + FiLM | Vision-Language Model (Gemini) |
| Action space | Tokenized | Tokenized |
| Training data | 130k episodes | 55k episodes |
| Control freq | ~3 Hz | ~1 Hz |
| Emergent skills | Limited | Multiple reported |

One thing I'm unclear on: do they fine-tune the VLM backbone or freeze it? The paper suggests mostly frozen weights with task-specific heads, but the writing is vague. If they're fine-tuning a massive pre-trained model on 55k trajectories, the compute cost is enormous. If frozen, then they're essentially doing in-context learning through action tokenization, which is elegant but limits expressiveness.

## Emergent skills

This is the part everyone talks about. RT-2 shows what they call "semantic generalization": the model learns skills it was never explicitly trained on.

Examples from the paper:
- Trained on pick, place, push. Tested on "wipe the table" (never seen). Model succeeds by learning to drag the object sideways in a wiping motion.
- Trained on grasping objects. Tested on grasping a bag by its handle (fine-grained spatial reasoning, not in training set). Works.
- Trained on single-object manipulation. Tested on rearranging multiple objects. Partial success.

The mechanism is that the VLM has learned rich semantic representations (from massive web + robotics pretraining), so when the policy head predicts action tokens in sequence, those tokens align with real-world affordances. It's not magic - it's transfer learning from language understanding.

> "The model learns to compose primitive actions into novel behaviours without explicit training, suggesting that scaling and pre-training unlock generalization in ways smaller models cannot."

This connects to [[PaLM-E]], which is even larger (562B parameters) and shows similar emergent behaviors. But PaLM-E is impossible to run in a real lab. RT-2 at least fits on an A100 and runs at 1 Hz inference on edge hardware.

However, I'm skeptical of how much of this is genuine compositional reasoning versus memorization of similar trajectories in the 55k set. Their test set is probably contaminated with very similar data. They should report generalization to truly out-of-distribution objects (e.g. objects not in ImageNet).

## Doubts

**Control frequency.** This is the biggest issue. 1 Hz means 1 second between action predictions. For dynamic tasks (pushing a moving object, reacting to disturbances), this is unusably slow. A human can correct a grasp in ~200 ms. RT-2 can't.

The paper doesn't really explain why they can't run faster. My guess: the VLM inference is the bottleneck. Full forward pass through Gemini or similar takes ~500-1000 ms even on good hardware. They could use distillation or quantization, but the paper doesn't explore this.

Also, I wonder if the tokenized action space itself causes issues. If actions are coarse-binned (e.g. "move_up_5cm"), the robot can't do smooth interpolation between bins. Each step is discrete and jerky. [[Control loop latency]] measurements from our own real arm show ~140 ms end-to-end latency, and even that causes oscillation in position control. 1000 ms would be a nightmare.

**Data efficiency.** 55k trajectories is still a lot. [[Open X-Embodiment#Numbers]] shows that pooling across 22 robots (55k becomes 1M+ episodes) helps enormously. So RT-2's results might depend on implicit access to that scale of data, or it might just need a lot of data. Unclear.

**Generalization limits.** All the robots in training have similar morphologies and workspaces. What happens with a radically different arm? A legged robot? The paper doesn't test this.

## Relation to our lab

We should use RT-2 as a baseline for soft gripper tasks. Our gripper data is small (maybe 500-1000 trajectories now), but the principle is the same: learn a policy from pixels and language instructions.

Two ideas:

1. **Fine-tune RT-2 on our data.** If we can get access to the model weights (probably not, Google keeps it proprietary), we could add a task-specific head for our gripper and fine-tune. But this requires compute and the frozen backbone might not transfer well to soft grippers (very different dynamics from the rigid grippers in RT-2).

2. **Contribute to [[Open X-Embodiment#Numbers]].** [[OpenVLA]] built on this dataset and already beats RT-2 with fewer parameters. Our gripper data would help. The 7B parameter model is something we can actually run and fine-tune with LoRA. This seems more realistic for us.

For the world model work: RT-2 doesn't learn an explicit world model, it's pure policy from images. But the same VLM backbone could be used as a pretrained encoder for our latent dynamics model. The semantic representations might help the model predict object states and gripper deformations.

Next: read OpenVLA properly and see if we can get it running on our real hardware. Also need to measure actual inference latency on our setup - might be worse than the Google numbers if we use cheaper hardware.

#paper #research/robot-learning
