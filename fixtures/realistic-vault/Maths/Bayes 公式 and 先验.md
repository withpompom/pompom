---
tags:
  - maths/probability
---

## 先验的作用

Bayes 公式太重要了。$P(\theta|D) \propto P(D|\theta) P(\theta)$，后验就是 likelihood 乘以 prior。看起来简单，但 prior 的选择会 dramatically 改变结果，尤其是数据很少的时候。[[Bayes rule cheat sheet]] 我放在旁边，经常要查。

问题是：如果你对 $\theta$ 一开始的认知完全不同，即使看到同样的数据，最后得出的结论也会差很多。这不是 bug，是特性。你在用已有的信息来约束答案。

## Coin example

简单例子：一个硬币，想知道是不是 fair。第一次投掷，结果是 H。现在问：这个硬币 heads 的概率是多少？

如果我用 uniform prior $P(p) = 1$（对所有 $p \in [0,1]$），一个 H 的数据告诉我 $p$ 可能偏向 heads，但不太确定。posterior 会是 beta 分布。

但如果我 prior 已经很强地相信这是个 fair coin，比如 $P(p) \approx \delta(p - 0.5)$，那么一个 H 也改变不了我的想法。信息没变，但我的答案会很不一样。

$$P(p | H) = \frac{P(H|p) P(p)}{P(H)} = \frac{p \cdot P(p)}{P(H)}$$

Likelihood 只是 $p$，但 prior 决定了这个 $p$ 在哪里被"拉"。

## Weak vs strong priors

Weak prior（如 uniform）对数据更 open-minded，但如果没有很多数据，答案会 swing 得很厉害。Strong prior 更稳定，但可能会 ignore 真实信号。

这让我想起 [[Sam Mandarin progress]]。他从完全的 zero prior 开始学中文，所以每个新词、每个音调都会 update 他的理解。现在他已经有一个不错的 model 了，但 strong misconception 要改就很难，比如 tone 2 和 tone 3 混起来。他的 prior 已经"固化"了。最好是早期多输入正确的信息，别让 bad prior 形成。

记得：prior 不是"随意"的，是你能用的全部已有知识。对得起这个词。
