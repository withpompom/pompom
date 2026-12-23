读了 Ted Chiang 的故事，总在想和我们的 world models 工作有什么关系。#reading/fiction #reading/books

## Digients 与 grounding

[[Exhalation]] 里的故事让我一直在想：software objects 怎样理解它们的世界？Chiang 的 digients 可以思考、学习、改变，但它们依然被限制在代码的逻辑里。我们的 gripper 也一样吧 - 它学到的任何东西都源于和环境的交互。没有 grounding，就没有真正的理解。

问题是，当我们训练一个 world model，它"知道"什么？一个 policy 从 learned model 里学会了怎样拿起物体，这和真正理解抓握的物理有什么区别？

> What we think of as understanding might just be the ability to predict what comes next.

至少对机器人来说是这样。

## World models

[[世界模型是什么]]，简单说就是学习 $s_{t+1} = f(s_t, a_t)$ - 给定当前状态和动作，预测下一步。但这不是普通的 video prediction。我们关心的是 latent space 里的动态：

$$z_{t+1} = f_\theta(z_t, a_t)$$

其中 $z$ 是压缩过的观察。模型学到的是环境如何对动作响应，不只是像素怎样变化。这是 grounding - 动作和后果的直接连接。

gripper 的 world model 知道：轻微旋转会让物体滑动，增加压力会固定住它。这些知识来自真实数据，不是硬编码的。

## Open question

Chiang 的 digients 永远卡在它们的代码逻辑里。我们的模型呢？一个好的 world model 是不是能超越它训练数据的分布？还是只能在已见过的范围内"理解"？

如果 gripper 没见过某种材质，学到的模型就不能预测。这是真的理解的限制吗，还是就是这样工作的？

#reading/fiction
