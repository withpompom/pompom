---
tags:
  - paper
  - research/robot-learning
authors: Hwangbo et al.
year: 2019
venue: Science Robotics
read: 2024-02-08
---

# 四足机器人 sim2real 读后

## 论文讲了什么

Hwangbo et al. 的这篇论文做的事情很直接：用 sim2real 训练 ANYmal 四足机器人学会敏捷的动作，比跳跃、快速转向这些。关键是他们没有用 [[Domain randomization]] 那种粗暴的方式（虽然也有一点），而是在 simulation 里加了一个 actuator network，让模型学会补偿 sim 和真实世界之间的差异。#paper

结果很扎实。机器人在真实环境里的表现没有大幅下降。这对我们做软体结构来说有启发，因为软体执行器的 nonlinearity 比刚体马达大得多。

## 执行器网络

actuator network 的思路是在 controller 和电机命令之间插一个小网络，这个网络学会了把理想的力转换成真实电机能做的动作。相当于学一个 inverse model，但只针对执行器这一层。

在他们的设置里，这个网络学到了延迟、摩擦、反应曲线这些东西。ANYmal 用的是 electric motors，已经相对线性了，但即便如此 network 还是有帮助。

对比 [[RMA]] 的思路，actuator network 是 offline 学的，embedded 在 policy 里。这更轻，也不需要 real-time adaptation 那套基础设施。

## 对软体抓手的启发

软体手指的 compliance 让一切都更复杂。弹性变形、粘性响应、和物体接触的不确定性, , 这些都很难在 sim 里精确建模。

我在想，可以不是学一个通用的 actuator network，而是学多个 specialized networks，比如抓不同 stiffness 物体的时候用不同的网络。类似 mixture of experts 的思路。或者用 conditional network，input 里加上对物体属性的估计。

这也连接到 [[Sim-to-real gap]] 的问题。我们的 grasp policy 在真实臂上丢了表现，friction 和 latency 贡献了大部分。actuator network 可以直接学这些。值得试。

下周和 Priya 聊一下能不能在软体抓手的控制里用这个思路。

#paper
