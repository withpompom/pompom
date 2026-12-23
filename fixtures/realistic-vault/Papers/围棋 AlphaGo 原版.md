---
tags:
  - paper
authors: Silver et al.
year: 2016
venue: Nature
read: 2025-03-30
---

## 论文概要

2016 年的 Nature 论文，Silver et al.，这就是改变一切的版本。我第一次读的时候已经知道了结果 - Lee Sedol 输了，但读 paper 的时候还是被震撼到。不是因为 AlphaGo 赢了，而是因为 architecture 本身的优雅。

Policy network 和 value network，两个神经网络分别学不同的东西。这个想法现在看起来很自然，但在 2016 年对围棋来说是新的。他们用了 supervised learning 从职业棋谱出发训练 policy net，然后用 self-play 的 MCTS 结果去优化。Value net 学的是局面评估，相当于围棋的感觉。combine 这两个东西和 tree search，就是 AlphaGo。

用 MCTS 不是新东西 - 计算机围棋早就用过。但这次的区别在于 neural networks 在每一步给 guidance。不是随机 rollout，而是 policy net 告诉你哪些着法可能是好的，value net 告诉你赢的概率。这样 search tree 就小得多，计算量合理。

## Policy net, value net, rollouts

论文的核心就是这个 pipeline。First they trained a policy network on 30 million positions from KGS and other sources，用 supervised learning 学职业棋手的着法。这给了他们一个初始的 prior - 虽然不完美，但足够好。

然后他们用这个 policy net 去做 MCTS。每一步不是随机探索，而是让 policy net 给出概率分布，你按这个去 sample。走到某个深度或者局面结束，value net 评估一下。这样你既有 search 的深思，又有 learned intuition 的指导。

> A number of pruning heuristics can be used to further reduce the search space without significantly weakening the algorithm.

这句话在论文里，讲的是他们其实还可以用额外的启发式方法，但 neural nets 的 guidance 已经足够强了。

Value network 是分开的。训练方式是用 self-play games，标记 outcome（赢或输），然后让 value net 去拟合棋局中每个位置的 value。相当于：这盘棋我可能赢，概率多少？到了这个着点。

## 第37手 and what it felt like

看 Lee Sedol 对 AlphaGo 的第二局 game 4，move 37。我那天和小雨看的 live stream，当时所有棋评家都懵了。Lee Sedol 的对手突然在 H13 下了一个 shoulder hit，这不符合任何开局常识。不是说这步棋坏，而是说... 没有人会这样想。

See [[Move 37]] - 我之前的记录。

那一刻的感受是，你看到了一个 policy 在做 human intuition 之外的东西。AlphaGo 不知道围棋的开局定式，因为 policy net 学的是棋谱统计和 value 函数的 gradient。它的"想法"是... 这个着法在我的 value net 看来，导向的局面是好的。也许不是因为开局原理，而是因为某种深层的 pattern 在 high-dimensional space 里。

Lee Sedol 之后说过，那一刻他意识到自己在和另一种智能下棋。不是更强的人类，是 alien intelligence。我当时年轻一点，现在再想，你看一个 policy network 输出的概率分布，它和人的直觉是同一个东西吗？也许是，也许不是。但在 Go board 上，如果赢了，就说话算数。

## 和 Zero 的区别

后来有了 [[AlphaGo Zero 读后]]，从零开始自我对弈，没有人类棋谱。读那篇论文的时候我哭了，不是夸张，真的。因为 Zero 重新发现了开局，发现了招式，但方式完全不同。没有 supervised learning，纯粹是自我强化。

这个原始版本，AlphaGo，依然依赖人类棋谱的 bootstrap。Policy net 要从职业棋手的着法学起。这是个优势，也是个局限。优势是快速收敛；局限是你永远被人类的历史绑架。

Zero 打破了这个。但说实话，我对原始版本的数学和架构的欣赏，和对 Zero 那种"从虚空中生出棋理"的感动，是不同的。

后来还有 [[MuZero]]，甚至学一个 learned world model，不需要规则。[[AlphaZero]] 一个算法下 Go、国际象棋和将棋。这些都是 extensions，但 source code 还是这个 2016 年的想法：neural networks + tree search。

## My own Go

我的 Go 水平很一般。3 dan maybe, if I'm honest probably 2 dan. 读这些论文的时候我从不想说"oh I understand how it plays better than me"。不懂。我怎么下棋？看起来没那么复杂。Pattern recognition，intuition，计算几步，感觉。

> [!note]
> 学习 AlphaGo 不是为了下棋下得更好。是为了理解 - 理解什么是直觉，什么是搜索，什么是学习。围棋和机器学习的交点。

这些 papers，特别是这个原始的一篇，让我对自己怎么思考有了不同的看法。我的 Go sense 是什么？就是一个 value network 吗？就是多年的 pattern matching？

最近在 re-learning characters，读古诗。《观棋》之类的，讲两个人下棋。古人就对 Go 有这种玄学感悟。现在我们有数学语言了，用 neural networks 说围棋。但神秘性... 还在。
