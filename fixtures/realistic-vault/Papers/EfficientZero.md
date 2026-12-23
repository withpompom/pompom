---
tags:
  - paper
  - research/world-models
authors: Ye et al.
year: 2021
venue: NeurIPS
read: 2025-01-08
---

## 总结

EfficientZero 出自清华，这篇 paper 我是冲着作者来的，哈哈。The core idea is that [[MuZero]] can learn Atari to human level with just 2 hours of gameplay data, not the usual 200 hours, if you add three key tricks: self-supervised consistency losses on the learned model, value prefix prediction, and off-policy correction. 很惊艳的是他们还做了 ablation，每一项都有意义。

What appeals to me: the framing that sample efficiency is about teaching the world model to be self-consistent, not just memorizing value targets. 这让我想到 [[AlphaGo Zero 读后]] 那种从无到有的自洽性，虽然 EfficientZero 不是 self-play。也让我想，如果机器人抓取也能这样, , 用更少的 trajectory，通过让 learned model 自我约束来学更快。

## Three changes to MuZero

**Self-supervised consistency losses.** The model predicts not only policy and value (like [[MuZero]]), but also auxiliary targets that should be consistent across rollouts: representation consistency, reward consistency, value consistency. So if the model rolls out state A -> state B -> state C, the value estimate at B should be consistent whether computed directly or bootstrapped from C. 这迫使 model 学到真实的 world structure 而不是 overfitting latent codes。

**Value prefix.** 不再让 value head 从 scratch 预测价值，而是分解为：value = prefix accumulated reward + suffix value estimate。Prefix 是直接从 trajectory 过去奖励计算出来的，suffix 只需要预测未来部分。Dramatically reduces the variance the network needs to learn.

**Off-policy correction.** When using a replay buffer with old policy data, they weight trajectories by an importance sampling ratio based on policy divergence. 防止用太旧的数据时 model 学歪。

Together, these three things make the model much more data-efficient. The paper shows they're not orthogonal ,  each helps in concert.

## Results table

| Task | Hours of data | Performance |
|------|----------------|-------------|
| Atari (human median) | - | 100% |
| EfficientZero | 2 | 100%+ (some games above human) |
| MuZero | ~200 | 100% |
| DQN | ~200+ | varies |
| Other sample-efficient methods | 8-10+ | <100% on many |

The table from the paper shows EfficientZero wins across almost all Atari games tested. Some games (like Qbert) it exceeds human performance with just 2 hours. On a few it's slightly below human but still in the ballpark. MuZero, remember, needed 200 hours on the same tasks.

## Doubts

> [!warning]
> 2 hours of Atari gameplay is still quite different from real-world data scarcity. Atari rewards are dense and every frame is useful. For robot manipulation, you get sparse rewards, occlusions, physics interactions that are continuous not discrete. Not sure the self-supervised consistency trick generalizes as cleanly.

Also: the computational cost isn't really discussed. They had to train these deep networks with consistency losses ,  does that burn more GPU than vanilla MuZero? If you amortize the training cost across the 2 hours of data, is it still efficient in wall-clock time?

还有，They assume you have a simulator or at least a well-defined reward signal. In real robot tasks, defining reward is half the problem. EfficientZero needs to see the reward, even if sparse.

## Could this work for manipulation

值得想想 apply 到 soft gripper 上。The learned world model part is appealing ,  we're already building a model for prediction. The value prefix idea could work if we set up reward shaping carefully (contact, grasp success, minimal force). Self-supervised consistency might help generalize across different object shapes, since the model would learn abstract object-gripper dynamics rather than memorizing specific trajectories.

But I'm skeptical about sample efficiency gains. [[TD-MPC2]] 和 [[DreamerV3]] 都是在 continuous control 上做的，他们已经展示了 sample efficiency 的改进，though not as dramatic as EfficientZero. The real question is: does EfficientZero's consistency machinery help _more_ in continuous space with contact dynamics?

可能值得试试 value prefix 在我们的 gripper network 上。Reward 可能是 contact-based (force feedback) + success flag，prefix 会是 cumulative contact energy，suffix 预测 remaining task completion。需要 careful reward design though.

最后想起，[[AlphaGo Zero 读后]] 里有个点：self-play creates self-consistency naturally。EfficientZero 用 learned model rollouts 代替 self-play，then enforces consistency explicitly。Less elegant philosophically, but pragmatic for environments where self-play isn't natural. For gripper learning, we don't have self-play either, so this angle might actually fit better than pure AlphaGo Zero ideas.
