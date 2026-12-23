---
id: 43490mt8jn
tags:
  - research/world-models/latent
---

# Frozen encoder or end to end

Ran the ablation today - frozen pretrained encoder trains faster but 在 task performance 上差了 8 points。不值得。小一点的 learning rate 加上 end to end finetuning 其实效果更好，虽然慢一点。

![[loss-curve.png]]

最后还是要 unfreeze everything。Priya 说她之前也试过同样的东西，frozen features 不够 task-specific，model 需要自己 learn the mappings。
