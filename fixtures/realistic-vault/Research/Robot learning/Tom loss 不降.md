---
id: 5bjy68dx5x
tags:
  - research/robot-learning
---

Tom的loss一直卡在0.3没往下降。调了半天发现是missing the [[Learning rate warmup]] - dynamics model根本没有预热。加上1000步linear warmup直接解决，loss开始往下掉。记一下以后碰到training stuck的第一件事就检查warmup schedule。可能和[[Ablation Tom ran]]的结果也有关，gripper那边的数据quality参差不齐。
