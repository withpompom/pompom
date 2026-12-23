## Main claims

Chen et al 的核心论点：diffusion policy 在 dexterous manipulation 上可以用非常小的数据集work，他们只用了200个 demonstrations 就能学到复杂的 hand manipulation tasks。关键是他们的 data augmentation strategy - 不是简单的 image crop or rotation，而是 geometric augmentation in action space 和 observation-conditioned diffusion。这样可以大幅增加 effective dataset size。

> Small datasets can work if you denoise actions conditioned on the right observations.

他们的实验表明 diffusion policy 对于 multimodal action distributions 的处理比标准的 behavior cloning 好得多。手部操作本质上是 multimodal 的 - 同一个观察可能对应多种合理的 grasping strategy。这也是为什么 [[Diffusion policy basics]] 的 iterative denoising 在这里特别useful。#research/robot-learning

## 我觉得有意思的地方

200 demos 这个数字让我有点怀疑 - 是不是太樂观了？但他们的 ablation 做得相当详细，数据增强的效果确实很明显。我喜欢他们把 action augmentation 和 observation augmentation 分开考察的方式。

另一个角度是，他们证明了你不需要 pixel-perfect data 就能学到 robust policies。这对我们现在做的 soft gripper work 很有启发 - 也许我们可以用更粗糙的 demonstration data。

Wei 之前问我 why not just use behavior cloning，这篇论文给了一个很清晰的答案：multimodality。BC 在这种情况下会averaging out，导致平庸的 learned actions。

## Doubts

数据增强的泛化性？他们在特定的 task 和 robot 上验证了，但不确定这套 augmentation 策略在 different morphologies 上是否也work。我们的软指 gripper 动力学很不一样。

还有就是 computational cost - diffusion 的 inference 是贵的。他们用了 DDIM 加速，但在 real deployment 上可能还是个问题。值得问问 Priya，她对 policy distillation 比较了解。

最后，200 demos 是手工标注的还是有其他辅助？如果全是手工那成本还是蛮高的。

#research/robot-learning
