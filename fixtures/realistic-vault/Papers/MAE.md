---
authors: He et al.
year: 2021
venue: CVPR 2022
read: 2024-10-09
---

# MAE

## 核心想法

Masked autoencoders 是个聪明的想法，就是把输入图像的 75% patches 遮住，然后让 encoder-decoder 重建原始像素。因为 masked 的比例这么高，model 被迫学到有意义的 representations，不然没办法 fill in the blanks。用 [[ViT]] 的 patch embedding 作为基础，然后加上 learnable mask tokens。简单但有效。#paper

论文主要讲的是 self-supervised learning，但我关心的是：这套方法对 tactile data 有什么启发吗？

## Why 75%

He 们做了很多 ablation，发现 75% masking ratio 是个甜点。太低的话 task 太容易，model 学不到什么；太高的话训练不稳定。从 information theory 的角度，75% 意味着 encoder output 必须足够 informative 来重建剩下 25%。所以 representations 自然而然地 encode 了 image structure 和 semantics。

但这对 pixel-level reconstruction 是对的。tactile 数据不一样。

## 我的疑问

Pixel reconstruction 真的是学习 world models 的最好方式吗？tactile data 里，raw pixel values（如果你把 pressure/force 当像素）可能根本不重要。重要的是 contact dynamics，force distribution，object properties。

重建原始 values 可能是 overkill。或者说，对于 manipulation，我只关心 latent-level 的预测。如果 gripper 想预测 object 会怎样动，需要的不是像素级别的精度，而是对 dynamics 的理解。

这就是为什么 [[I-JEPA]] 感觉更有希望。

## Relation to I-JEPA

[[I-JEPA]] 做的是预测 masked block 的 latent representation，不是像素。LeCun 的论点是对的：pixel reconstruction 太低级了。对 tactile gripper，我们想学的是 "what will the object's state be"，不是 "what will the sensor readout be"。

两个方法的 tradeoff：MAE 更容易实现，有现成代码，[[DINOv2]] 也是基于这套思路。但 I-JEPA 可能 scale 更好，而且更接近我们想要的 inductive bias。

Next step：试试用 [[DINOv2]] 预训练的 features 作为 target，然后做 gripper 的 masked prediction。这样结合两个方向的优点。

#paper #research/world-models
