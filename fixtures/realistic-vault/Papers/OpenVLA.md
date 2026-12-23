---
tags:
  - paper
  - research/robot-learning
  - paper/to-reread
authors: Kim et al.
year: 2024
venue: CoRL
read: 2024-12-05
---

## Summary

OpenVLA is a 7B parameter vision-language-action model built on Llama 2 and Prismatic Vision Transformer. The thing that matters: it outperforms [[RT-2]] and RT-2-X on most manipulation benchmarks despite having fewer parameters. The architecture conditions on vision + language in a single forward pass, then decodes action tokens directly. Uses a fairly straightforward training recipe - supervised finetuning on action sequences, no RL. The open weights release is genuinely useful; this is what people will probably finetune on instead of scrambling for RT-2-X access.

Compared to similar scale models, the efficiency is striking. They claim cleaner architecture than some competitors, though still not radically different from the lineage of [[RT-2]]. The language conditioning feels more natural than some tokenization approaches - just text prompts alongside the image.

## Training data

Trained on a mix of public datasets: BRIDGE, Oxe (their own curated set), and some proprietary stuff. The diversity of training data was clearly important - they show nice scaling curves with more robot data. The exact composition isn't fully detailed in what I read, but the principle is familiar from [[Open X-Embodiment]]: more robots and tasks means better generalisation.

| Model | Size | Avg. Success |
|-------|------|--------------|
| OpenVLA | 7B | 72.4 |
| RT-2-X | ~55B | 71.1 |
| OpenVLA-7B ft | 7B | 78.3 |

## Could we fine-tune it

Yes. They explicitly show LoRA finetuning works - quick adaptation on specific tasks with modest data. For us, if we collected maybe 500-1000 trajectories of gripper manipulation, we could probably get decent performance. The 7B size means we can actually run finetuning on decent hardware, which was a blocker with larger models.

- [x] Check if weights are actually open
- [ ] Benchmark on simple pick task
- [ ] Think about whether to fine-tune or use for sim2real transfer

## Doubts

The success rates plateau. 78% on some tasks is still not great for real deployment. They don't discuss failure modes much - is it visual ambiguity, action discretization, or something else? And the language conditioning: useful for generalisation in principle, but do people actually use it or just prompt the same way every time? Would be curious how much the language part matters versus just the vision.

Also wondering about action space. They use token-based actions like [[RT-2]]. For continuous soft gripper control, might not be ideal. [[Octo]] looks more promising for that.
