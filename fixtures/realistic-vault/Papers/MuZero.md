---
id: qpgn3ka6n4
tags:
  - paper
  - research/world-models
authors: Schrittwieser et al.
year: 2020
venue: Nature
read: 2024-07-30
---

# MuZero

## Summary

MuZero 解决了一个聪明的问题：你不需要学一个完整的世界模型。Instead, learn a model that predicts only the things you actually need for planning - 奖励、价值函数、还有策略。The paper shows that on both Go and Atari games, you can master them without ever knowing the rules. Just predict $V(s)$, $R(s,a)$, and $\pi(s|a)$ in latent space, then do tree search. Very elegant.

掌握围棋和 Atari 只用这三个量，没有对游戏规则的显式建模。这让我想到，maybe we're overthinking world models for manipulation. Do we really need to predict pixel dynamics?

## Model without rules

The key insight: learn an abstract model in latent space that only predicts reward, value, and policy. 不学完整的 transition dynamics，这是和其他 model-based RL 的关键区别。You can do planning without understanding what the world actually looks like.

Tree search over these learned quantities converges to AlphaZero-like performance. They trained it from scratch on Go and got competitive play. On Atari it beats model-free baselines. The model is compact, the planning is efficient.

> [!note]
> 这说明 model-based planning 不一定要学完整的世界模型。学你需要的就够了。

## 围棋 feelings

When I read about MuZero mastering Go, it felt different than the usual papers. 没有棋谱，没有人类知识，就从随机开始自我对弈。Makes me think about all those 古谱 I've been trying to read - the ideas those players had centuries ago, and now a model finds similar strategies starting from nothing.

看 [[AlphaGo Zero 读后#作为围棋爱好者]] 时感受到了那种感动，但 MuZero 更 abstract。It doesn't even need to model the board. There's something both beautiful and slightly unsettling about that.

## Link to world models

This connects to the broader question in [[AlphaGo and world models]]. In Go, the state space is discrete and the rules are fixed - perfect for abstract planning. But contact-rich manipulation is messier. Do we need actual tactile prediction, actual dynamics?

我们在软夹爪的工作中一直问：学什么才够用？ [[World Models]] showed that dreaming in latent space works for simple navigation. [[TD-MPC2]] does it better with MPC planning. But those are all still trying to predict something about dynamics.

MuZero suggests maybe we should predict only value, reward, and policy. For manipulation though, I suspect you need more - contact makes prediction harder. But the philosophy is interesting: 不学不必要的东西。
