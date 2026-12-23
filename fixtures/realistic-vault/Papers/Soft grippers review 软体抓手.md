---
id: 18ayxgebck
authors: Shintake et al.
year: 2018
venue: Advanced Materials
read: 2024-07-20
---

# Soft grippers review 软体抓手

## Overview

Shintake et al. 的 review 还是很全面的，2018年的东西但基本框架没过时。他们把 soft gripper 分成几类 actuator type，各有各的 tradeoff。关键是我们要清楚自己的 constraints 是什么。

主要思路：soft gripper 比 rigid gripper 更安全，适合 delicate objects，但控制更难、力量更小。传统工业机械手不行的地方，soft 可能有优势。但是 "soft" 不是魔法，还是要 trade off 速度、力量、感知、可重复性。

他们讨论的 actuation types 分别是：pneumatic (气压), tendon (肌腱), jamming (阻塞), electroadhesion (静电粘附)。还有一些混合方案。

#paper #research/robot-learning

## 驱动方式 comparison

| Actuator Type | Advantages | Disadvantages | 应用 |
|---|---|---|---|
| Pneumatic | 力量大，响应快，成本低 | 需要 pump，noise，精度难 | general manipulation |
| Tendon | 精度高，可以 backdrive，紧凑 | 摩擦损失，拉伸弹性 | fine manipulation |
| Jamming | 简单优雅，自适应 | 反应时间慢，力量有限 | soft universal gripper |
| Electroadhesion | 精细控制，无需气源 | 只适合某些材料，功耗 | special surfaces |

**Pneumatic**: PneuNets (fiber-reinforced pneumatic actuators) 现在是标配。膨胀时产生弯曲运动，可以 stack 做更复杂的形状。问题是控制需要很多 solenoid valve，还有 compressibility 的非线性。气管连接也烦人，特别是如果 gripper 需要移动的话。Shintake 的数据显示 response time 可以到 100ms 左右。

**Tendon-driven**: 用 cable 拉 gripper 的 skeleton。优点是可以精确控制，force feedback 好一点（因为 cable tension 好测量），而且可以 series elastic actuator。缺点是 friction，cable routing 的设计很关键。[[Pneumatic vs tendon actuation#Decision for now]] 里我有更详细的比较。

**Jamming**: [[颗粒阻塞抓手]] 提到的 Brown et al. 的方案很聪明 - coffee grounds in balloon, 抽真空就硬化。通用性好（能抓各种形状），但反应慢，力量不够大，对 fragile 的东西不一定安全。

**Electroadhesion**: 很新，但需要专门的材料，也很难扩大规模。实验室好玩，实际用处有限。

> [!note]
> Soft gripper 不是要替代 rigid gripper，而是找到合适的 niche。我们的 project 不是 general manipulation，所以不需要追求 generality。

## What we need for the lab gripper

我们要做的是 soft pneumatic gripper，focused on learning world models for contact-rich manipulation。所以：

- [ ] Actuation: pneumatic，因为 fast 和 force 都够，cost-effective
- [x] 已经决定用 PneuNets 的基础设计
- [ ] 3-4 fingers，not trying to be too complex for now
- [ ] 需要 embedded sensors (pressure, maybe IMU?)
- [ ] 要能接 robot arm，所以要 quick-coupling
- [ ] 设计要 modular，方便 iterate

关键问题是 control。Pneumatic gripper 的 nonlinearity 和 hysteresis 很强。要么学习一个 world model 来补偿，要么用 feedback control。我们选的是前者 - 用 learning 从 images 和 pressure 读数来 predict 下一个 state。

相比 [[Dactyl 灵巧手|dactyl 灵巧手]] 的 massive domain randomization 和 in-sim training，我们想走 data-efficient 路线。所以 gripper 设计本身要易于控制和预测。太复杂的 nonlinearity 对 learning 不利。

这就是为什么我倾向 [[Pneumatic vs tendon actuation#Decision for now]] 里的 pneumatic 方案，但要 keep the fingers simpler，maybe fewer segments。

接下来要读 [[Reading list soft grippers#Recent]] 里的最新 sensing papers，看看有没有 low-cost pressure/tactile sensing 的新方案。目前考虑的是薄膜压阻式传感器，but those are expensive and not very robust。

[[Gripper design v2]] 会包括初步的几何设计和 control algorithm 框架。

## Open questions 待查

- Silicone 的 material properties 对 learning 有多大影响？不同的 durometer (Shore A) 会显著改变 dynamics 吗？
- Hysteresis 怎么 model？linear elasticity 不够，要不要用 viscoelastic model？还是 learning 可以自动 capture？
- Pressure sensing 精度需要多少？10% 够不够，还是需要 1-2%？
- 手指的 contact geometry 对 friction 和 rolling 的影响。需要 high-fidelity sim 还是粗糙的 model 够？
- 对比 pneumatic 和 tendon 时，有没有 hybrid 的方案值得考虑？
- 气源的 pressure regulation - closed-loop 还是 open-loop？Compressor noise 怎么处理？

Talk to Priya 和 Tom 关于他们之前的 gripper 实验。也要看看 Wei 有没有做过类似的。

下周问 Okafor 能不能 allocate 一些 budget 买材料和 sensors，先做 breadboard version。
