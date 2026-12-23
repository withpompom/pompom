---
tags:
  - paper
  - research/robot-learning
authors: Chi et al.
year: 2024
venue: RSS 2024
read: 2025-03-02
---

# UMI

## Summary

刚读完 Zhao et al. 的 UMI paper。挺有意思的思路：用一个 handheld gripper + GoPro 来收集 demo，不需要真正的 robot arm。他们的 gripper 有两个 Fin Ray fingers（柔性的，像鱼鳍），能抓握各种物体。然后用这些 demo 去训练 policy，最后部署到真实的机械臂上。看起来比传统的 teleoperation 更便宜、更灵活。

关键的创新点是 gripper 本身的设计和数据收集的方式。他们不是在机械臂上做 teleoperation，而是让人直接拿着 handheld gripper，GoPro 记录视角和动作。这样可以快速迭代，而且 demos 的 diversity 可能更高。对比 ALOHA 需要一个完整的机械臂系统，UMI 的成本低很多。

## Hardware 设计

The handheld gripper is deceptively simple. Two Fin Ray fingers made from silicone, 3D-printed TPU structure underneath. The fingers are passive, no sensors on them, and compliance comes just from the geometry. They mounted a GoPro and some IMU to track the hand pose. Everything fits in your palm, 所以 operator 的自由度很高。

Fin Ray 指的 inspiration 来自鱼鳍，柔性但有刚性的轴心。这个设计在软体抓手里很常见，见 [[Soft grippers review 软体抓手]] 的讨论。但在 UMI 这里，他们用的是 TPU 3D printing 而不是传统的模压。

The gripper's compliance is actually an advantage. It conforms to object shapes naturally, 不需要精确的 force feedback。When you're collecting demos by hand, this passive compliance 减少了 operator 的心理负担, 你不用想太多关于 gripper 内部的力，就像拿着真正的软指一样。

设计细节看起来够 robust：

| Component | Choice | Why |
|-----------|--------|-----|
| Fingers | Fin Ray (silicone) | Passive compliance, handles variations |
| Actuator | Tendon (cable-driven) | Simple, direct control |
| Sensing | IMU + visual (GoPro) | Ego-centric view, minimal wiring |
| Frame | 3D-printed TPU | Custom geometry, low cost |

- [x] Read through gripper CAD description
- [ ] Check if they published STL files (need to verify)

## Policy and latency matching

他们用的 policy learning framework 其实很标准。数据收集后，拿去训练某种 visuomotor policy。Latency matching 是关键, gripper 的动作应该和 robot arm 的动作在时间上 align。这对于 learning from demonstrations 很重要，否则 policy 会学到错误的因果关系。

他们提到用了 action chunking 的思路，类似 [[ACT and ALOHA]] 的做法。把一段时间的连续动作分组成 chunks，然后 predict chunks 而不是单帧的动作。这样可以减少 compounding error，也让 policy 的输出更稳定。

有个细节印象深刻：他们在 handheld gripper 和 robot gripper 之间做了 kinematic mapping。因为两个 gripper 的几何不同，direct action transfer 不行。所以他们在 gripper space 里做 policy learning，然后映射到 robot 的 joint commands。听起来简单，但要 tune 得好需要理解两个系统的物理特性。

这让我想起 [[Diffusion Policy|diffusion Policy]] 的多模态分布处理方法。UMI 虽然没有用 diffusion，但 action chunking 也是在解决类似的问题, 处理 demonstration 中的多样性。

## What I liked

首先，**成本和实用性**。不需要多个昂贵的 robot arms。一个 handheld gripper + 手机/GoPro，几百块钱就能开始收集数据。这对于 prototyping 新任务特别有用。

其次，**ego-centric 视角**。GoPro 是 gripper-mounted，所以 policy 看到的视角就是 operator 看到的。这个 inductive bias 很强, 如果人类能通过这个视角完成任务，policy 也更容易学到。对比固定的 exocentric camera，ego-centric 的 generalization 通常更好。

第三，**gripper 的 passive compliance**。不用 servo control fingers，不用 force feedback sensors，减少了硬件复杂性。Fin Ray 的设计很 elegant，柔性但可控。

他们的数据集包含了各种日常操作任务, opening drawers, picking up objects, placing things。虽然不是特别复杂的 dexterous manipulation，但涵盖了实际应用中最常见的场景。

- [x] Read task list in paper
- [x] Watch demo videos (都很流畅)

## Doubts

**Generalization to new gripper morphology**. 他们用 handheld gripper 收集的 demo，部署到 robot gripper 时会有 domain gap。虽然他们做了 kinematic mapping，但 gripper fingers 的柔性特性能完全转移吗？一个 rigid gripper 和 Fin Ray 柔指的 contact dynamics 是不同的。

他们好像没有深入讨论 failure cases。什么情况下这个方法会失败？比如需要高精度或者高力度的任务呢？Fin Ray 的被动顺应性在某些场景可能是缺点。

关于 **latency matching** 的细节不够清楚。他们说做了 temporal alignment，但具体算法是什么？怎样处理 operator 的反应时间变化？如果 demo 中有犹豫或者重新尝试，policy 怎样学？

> [!warning]
> 数据标注的工作量没有明确说。即使用 handheld gripper，还是需要标注每一帧的 gripper state 吗？还是完全无监督学习？

**Sim-to-real transfer** 的讨论也比较少。他们直接用 real demos 训练，不用 simulation。这样的好处是 domain gap 小，但坏处是很难扩展到更多的 variation（different objects, lighting, etc.）。

## Policy and latency matching

不过要说最有启发的，还是他们如何处理 real robot deployment。[[Mobile ALOHA]] 也做过类似的事，用 handheld controller 的 demonstration 去控制 mobile base。UMI 更进了一步, gripper 本身也是从 demo 学来的，不只是 arm motion。

## 对我们 gripper 的启发

This is the interesting part for our soft gripper project. 几个想法：

1. **能否用 Fin Ray 设计来做 demo collection？** 我们现在的 soft gripper 原型用的是不同的设计（hybrid pneumatic/tendon）。但如果我们为了数据收集单独做一个 handheld Fin Ray 版本呢？操作者的反馈会更直观。然后用这些 demo 去训练 policy，最后部署到完整的 lab arm 上。

   见 [[Soft grippers review 软体抓手]]，Fin Ray 在各种软体设计中确实比较好用。成本低，3D printable，compliance 自然。

2. **数据收集的 checklist**. 我们现在的 [[Teleop data collection setup]] 是针对机械臂的。如果用 handheld gripper，流程会简化很多, 不需要复杂的 sync，不需要多个 camera。但我们还是要保持 50-demos-per-task 的目标（跟 Marta 说好的）。

3. **Kinematic mapping and sim validation**. 我们的 soft gripper 比 UMI 的更复杂（pneumatic actuation）。直接的 kinematic mapping 可能不够, 可能需要在 simulation 里先验证，然后再上真机。这对 policy 的鲁棒性很重要。

4. **Comparison with existing ALOHA data**. Tom 想在我们的 soft gripper 上试 [[Diffusion Policy|diffusion Policy]]。如果我们也用 UMI 式的 demo collection，能不能跟已有的 ALOHA 数据混在一起训练？多样的 gripper morphology 的 demo 能提高 generalization 吗？

要是真的做这个方向，需要先 prototype 一个 handheld Fin Ray gripper。联系 Wei（visiting student）看他有没有兴趣。关键的问题是：**demo 收集的时间成本和质量**，对比用现有的 teleoperation setup。

- [ ] 做个成本估算 (Fin Ray gripper vs. 现有 setup)
- [ ] 跟 Marta 讨论是否在 demo collection pipeline 里加这个选项
- [ ] 看看 UMI 是否开源了 gripper 的 CAD

总的来说，这篇论文的思路很 pragmatic。不是追求最 sophisticated 的算法，而是用巧妙的 hardware 设计来简化整个 pipeline。对我们软体抓手的 demo collection 有实际参考价值。
