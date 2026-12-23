---
tags:
  - paper
  - research/robot-learning
authors: "Rus, Tolley"
year: 2015
venue: Nature
read: 2025-04-10
---

# Rus and Tolley soft robots

## 综述概要

Rus 和 Tolley 的 2015 Nature review 是很全面的软机器人入门。基本上覆盖了 design, fabrication, control 三个方向，对我们的 gripper 项目很有用。他们的观点是软机器人有五大优势：adaptability, safety around humans, power efficiency, 小型化，还有成本。但是每个优势都要付出代价 - 通常是 control 变得更难。

关键洞察：软机器人的本质在于 compliant materials 和 distributed actuation。不是刚性关节加传感器那套。他们说：

> The combination of soft materials with active actuation gives robots the ability to interact delicately with their environment while still generating significant forces.

这句话对我们特别重要，因为 soft gripper 就是这个交集。#paper

## Materials and actuation

Materials 的选择决定了一切。论文重点讲了几种：

- Elastomers (PDMS, silicone rubber): 便宜，易加工，compliance 好。但是 degradation 在紫外线下。
- Hydrogels: 能吸水，biocompatible，但是 mechanical stability 差，容易干裂。
- 纤维增强复合材料：加强 modulus，可以精确控制形变方向。

Actuation 有四种主要方式：

| Actuation type | Advantage | Disadvantage |
|---|---|---|
| Pneumatic | 力大，响应快 | 需要气源，控制不精密 |
| 肌肉线 (tendon) | 精密控制 | 摩擦损失，反应时间长 |
| 电活聚合物 | 小型，低功耗 | 应变小 |
| 磁性液体 | 无接触驱动 | 磁场需要很强 |

我们的项目现在用 pneumatic，简单而且有力。但看过 [[Soft grippers review 软体抓手]] 之后，我在想要不要试试 tendon-driven 的混合方案 - pneumatic 做粗力，细微调节用 cable。

[[颗粒阻塞抓手]] 也在这篇论文里提到了，虽然只是一例。万能设计，但对易碎物体真的不行。

- [x] 重新读一遍 actuation 部分
- [ ] 跟 Priya 讨论混合驱动的可行性

## Fabrication

论文的 fabrication 章节讲了 soft robotics 最实用的两个技术：molding 和 3D printing。

**Molding** 最传统，还是最可靠。硅胶、PDMS 倒进模具，固化，脱模。精度取决于模具，复杂形状需要多部件拼接。我们的第一代 finger 就是这样做的，效果还不错，但是模具成本高。

**3D printing** 进展很快。他们讨论了几种：
- FDM with soft materials: 材料还在改进，精度一般。
- Polyjet: 可以一次成型多种硬度，最灵活。但是后处理复杂。
- Direct ink writing: 对 hydrogel 和 paste 友好。

还有一个 hybrid approach，先 3D print 框架，再浇注柔软部分。我们的 gripper 可能用这个。Tom 已经试过用 Ultimaker 印一些 rigid 的 mounting bits，加上浇注的 silicone 指尖。

对材料的要求是：要能流动（倒模或打印），固化不能放热太多（否则会烧伤其他部件），固化后要有合适的 durometer（邵氏硬度）。Shore A 40-60 对我们的应用应该差不多。

- [ ] 问 Marta 我们库存多少 Shore A 50 的 silicone

## Control 和 sensing 的缺口

这是论文里我最不满意的部分。他们在 control 上的讨论有点表面，因为当时的方法太 ad-hoc 了。大多数 soft robot 还在用 open-loop control - 就是给固定的气压或电流，然后希望最好。

有一些 closed-loop 工作用 camera feedback，但都很粗糙。问题是 soft robot 的 dynamics 非常 nonlinear，很难建模。理论 model 需要考虑 material properties，几何变形，还有 coupling 效应。

**Sensing 的缺口尤其大。** 软机器人本身就很复杂，你还不知道它在做什么。没有关节角度的编码器，没有力反馈。论文提到了几种 sensor：

- Strain gauge：贴在 silicone 上，但是容易脱落，信号噪声大。
- Capacitive sensor：可以做成柔软的，但是分辨率低。
- Optical fiber：响应快，但是集成困难。

[[GelSight]] 这样的高分辨率触觉传感器原理很好 - 用相机拍 elastomer 表面的形变。但问题是 gel 本身有刚度，会对抓手的 compliance 产生硬化效果。我一直在想怎么找到平衡。

对于我们的 gripper，现在的想法是用几个简单的 strain gauge 监测 finger 的弯曲，加上一个低分辨率的 pressure sensor 在 gripper base。这样起码能知道是否夹住了东西。真正的 object shape sensing 还是个开放问题。

## 对项目的影响

这篇论文给了我们一个清晰的技术景观。几个具体的方向：

1. **材料选择** - 坚持 silicone，Shore A 50 或 55，PDMS 也可以但 degradation 要考虑。混合硬度的设计（某些地方印刷更硬的部分）可能更有效。

2. **制造方法** - 对我们来说，hybrid approach 最实际：rigid base 用 3D print，compliant finger 用浇注或 polyjet。Wei 可以帮忙测试不同的模具材料。

3. **控制策略** - 不要过度设计。从 open-loop + 简单反馈开始，逐步加复杂度。学习 world model 的想法很好，但先要有基础的 sensor signal。

4. **Sensing** - 这是我最想改进的。简单 strain gauge 作为 MVP，然后看能不能集成某种低成本的 tactile feedback。GelSight 太 stiff 了，但原理可以借鉴。

论文的最后一句话其实总结得很好：软机器人是材料科学、控制理论、和机械设计的交叉。没有银弹。

- [x] 给 Dr Okafor 总结这篇论文的要点
- [ ] 跟 Priya 和 Tom 一起讨论 control 和 sensing 的实验计划

#paper
