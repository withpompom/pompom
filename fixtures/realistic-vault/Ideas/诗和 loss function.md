---
tags:
  - idea
  - writing
---

# 诗和 loss function

## 格律即约束

格律就是 constraint。五言绝句、七言律诗，字数、平仄、对仗 ,  都是硬的限制条件。写诗的时候脑子在做什么？在 feasible region 里面找最好的解。不能随意改字数，就像训练网络时加上 regularization term，限制参数的空间。

平仄之间的张力有点像 Lagrange multiplier 在工作。诗人要表达某个意象，但同时得满足格律，这两个目标有时候冲突。在这种冲突下反复打磨，最后找到的那个词，往往比完全自由的创作更精准。

## Loss 的类比

想象诗的质量是某个 loss function：

$$L = L_{\text{sense}} + \lambda L_{\text{constraint}}$$

其中 $L_{\text{sense}}$ 是意象的清晰度、感受的真实度，$L_{\text{constraint}}$ 是违反格律的惩罚。好诗就是在满足约束的前提下，semantic loss 最小的那个。

杜甫说"国破山河在"，为什么这四个字这么绝？partly because it satisfies the constraint of tone and length perfectly，but also because under that very constraint，他找到了最 precise 的表达。[[读杜甫的一点想法]]

> 沉舟侧畔千帆过，病树前头万木春。

格律强制了节奏，节奏又强化了意思。

## 会不会太牵强

说实话，这个类比有点 cute 但可能不深。Loss function 本质上是数值化的，而诗是感受的、意象的。用 optimization 的语言来谈诗创作，容易把最后的灵性忽略掉。

格律确实是约束，但约束之下的诗人不是在 optimize 某个数值目标，而是在 dance with limitations。可能不用硬生生套数学框架。还是先写下感受，找找有没有什么真的新东西再说。
