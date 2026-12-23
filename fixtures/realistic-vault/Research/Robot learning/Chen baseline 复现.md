---
id: afcypc6zn5
---

# Chen baseline 复现

## 目标

Reproduce Chen et al's results on the pick-and-place task from their 2023 paper. They report 94% success rate with their world model approach, which is impressive compared to the diffusion baseline (88%). 想看看我们能不能hit those numbers，and understand where the gap comes from if we can't. Also need to figure out if the differences are in their training procedure, hyperparameters, or just noise from different random seeds.

Related: [[Reading Chen et al 笔记]]

## Setup

- [x] Clone their repo and install dependencies
- [x] Download their pretrained encoder (ResNet50 trained on COCO)
- [x] Run data preprocessing on our pick-place dataset (300 demos, similar distribution to theirs)
- [ ] Get three seeds before claiming results
- [ ] Email authors if numbers still don't match

Training setup:
- Model: Latent world model + MPC planner
- Encoder: frozen pretrained, 256-dim bottleneck
- Dynamics: 2-layer MLP, 512 hidden, trained with MSE on next frame prediction
- Action space: 4D (x, y, z, gripper)
- Episode length: 50 steps
- Batch size: 32
- Learning rate: 1e-4 with cosine annealing
- 50k training iterations

```python
# reproduction config
model_config = {
    'encoder_type': 'resnet50_pretrained',
    'encoder_freeze': True,
    'latent_dim': 256,
    'dynamics_layers': 2,
    'dynamics_hidden': 512,
    'mpc_horizon': 15,
    'mpc_samples': 256,
}
```

数据集构成 (our version):
- 300 trajectories, recorded with the same robot arm setup
- Balanced across 5 gripper types
- Lighting conditions: mostly lab, some with variation
- Objects: 20 different small items (same 20 as paper)

They mention using 200 demos in their main results, but the appendix is unclear about train/val split. Assumed 160/40.

## 结果 vs paper

| Metric | Chen et al | Our Seed 1 | Our Seed 2 | Our Seed 3 |
|--------|-----------|-----------|-----------|-----------|
| Success rate (%) | 94 | 86 | 84 | 87 |
| Avg return | 48.2 | 41.3 | 39.8 | 42.1 |
| Test episodes | 100 | 100 | 100 | 100 |

平均差距是 -7.7 个百分点。Not catastrophic但是还是有点烦。 Diffusion baseline的对标应该是88%，我们现在跑到了86% average，所以gap确实存在。

Failure modes观察:
- Mostly happens when gripper approach is slightly off-axis (gripper lands 2-3cm away from object center)
- Occasional overshooting in z-direction, hits the table
- Maybe 15% of failures是world model预测出了虚假的物体位置

也测了[[LIBERO results]]上的这个模型，Performance on LIBERO-Spatial is 79% (vs their reported 82%), LIBERO-Long is 57% (they say 61%). 看起来方向是对的但是幅度都小一点。

## 可能的原因

**1. Data preprocessing differences**
Their camera setup uses a different intrinsic calibration. I'm using the standard Logitech C920 params but maybe they have a different camera? 检查了一下repo的README，没提。要问。

Also, they might be doing additional data augmentation (色温, 轻微旋转) that isn't documented. [[Reading Chen et al 笔记]] mentions their focus on augmentation but the actual augmentation pipeline in code is minimal.

**2. Encoder initialization**
说是用 ResNet50 from timm, but which checkpoint? ImageNet-1k supervised或者有没有用过别的数据? Pretrained weight的版本差异会影响。

**3. MPC planner implementation**
They use cross-entropy method (CEM) for planning, 15-step horizon, 256 samples. 我实现的CEM是标准的高斯更新，但他们可能用了其他的sample distribution或者elite ratio不一样。checked code - elite ratio looks standard (0.2) but maybe the initial temperature is different.

**4. Hyperparameter sensitivity**
Learning rate 1e-4 might not be optimal for our data distribution. 试过1e-3和5e-5，1e-3太快就overfitting了 (train loss keeps dropping但test loss上升 after 30k steps)。1e-4还好但也许需要 warmup?

**5. Random seeds / statistical noise**
Three seeds都在84-87%之间，这就是noise. 需要more seeds, ideally 5-10. But also - maybe our evaluation protocol is different? We test on 100 held-out episodes; they might use different split ratio.

**6. Our dataset might actually be slightly different**
比较object list和我们用的。Checked - same 20 objects but maybe lighting in our lab is worse? Object pose distribution might differ。

## Next steps

- [x] Email Chen et al asking about: (a) exact ResNet50 checkpoint, (b) data augmentation details not in code, (c) elite ratio and temperature in CEM
- [ ] Run 5 more seeds (total 8, 需要2-3天计算)
- [ ] Try different learning rate schedules: warmup + cosine
- [ ] Inspect failure cases more carefully - record videos of失败的20个episode
- [ ] Check if they used any task-specific data preprocessing (object masking, normalization)
- [ ] 如果还是gap，考虑他们是不是用了私有数据或者私有augmentation

Also planning to write up[[Reproducing a paper in two weeks]]的后续 - 这次我们有两周时间（可能性小）或者一个月（更现实）。Key lesson from last time: 一定要early communication with authors rather than guessing。

#research/robot-learning
