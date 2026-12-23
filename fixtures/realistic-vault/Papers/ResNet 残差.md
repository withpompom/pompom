---
tags:
  - paper
authors: He et al.
year: 2015
venue: CVPR 2016
read: 2024-09-28
---

He Kaiming 真的是聪明。The skip connection - just adding F(x) + x - sounds trivial but it's the difference between training 152 layers and actually having them work. 梯度流动，gradient flow through the identity path. 早期的很深网络根本学不到东西，但加个residual branch就行了。

Why everyone in the lab still uses ResNet-18? 稳定，快，backbone好用。Priya says it's boring, but boring is reliable. Tom tried EfficientNet last year, barely faster, worse on our gripper dataset. 就用ResNet-18吧。
