---
id: rqzdhws8vv
tags:
  - project/gripper
status: idea
---

## 棋感和 grasp

Playing Go these past few months has made me think differently about grasps. Not in an obvious way - there's no direct parallel - but 棋感, that intuition about shape and which moves "feel right", seems connected to what we're doing with the gripper.

In Go you learn patterns. A group is alive or dead not because you calculated everything but because you've seen similar shapes a thousand times and you know. Same with grasps: when I look at the world model's predictions for a mug at different angles and gripper positions, I should be able to tell which one will work without simulating forward five steps. The shape of the contact, the pressure distribution Wei measured last month - these form a kind of grammar.

But there's a catch. In Go the board state is fixed and deterministic. A stone doesn't slip. In grasping, even if our [[World model 接口]] is perfect, 物理本身 is stochastic. The egg in [[Grasp success table]] succeeds eight times out of ten at this particular angle and force profile, and we don't fully understand why the other two fail. That's not noise in our model - that's the system. So intuition can only carry you so far. You still need to try.

棋感也是关于 tempo - 速度，节奏。In Go, sometimes the "correct" move is not the local best move but the one that seizes initiative. You sacrifice a small thing to play first next. I wonder if there's something like this in grasp planning. The gripper doesn't move fast enough to exploit real-time manipulation like hand in-hand reorientation, but maybe the 世界模型 could learn that sometimes a weaker grasp taken immediately is better than waiting for the perfect one. We haven't tested this at all.

## Search depth

How deep should we search? In Go, AlphaGo searches thousands of positions but still relies on a learned value function - it doesn't look all the way to the end. Most human players barely look two or three moves ahead, relying instead on evaluation.

For grasps, we have two choices. One: use the world model autoregressively, unroll it five or ten steps forward, pick the grasp that leaves the object most stable. This is expensive. The model is imperfect, and 误差积累. Two: learn a value function - a separate network that predicts grasp success directly from the image and candidate gripper pose. This is what Priya has been experimenting with, and it's much faster, but it needs data.

我觉得 we're somewhere in between. The world model gives us something like a lookahead, but 我们没有足够的 computational budget to use it the way AlphaGo does. And the value function approach assumes the training distribution is representative, which it definitely isn't yet - we've only tested maybe fifty object instances.

深度也取决于 what we're trying to do. If the goal is just "pick up the object without dropping it", maybe one or two steps ahead is enough. Predict: "will this grasp close successfully?" If the goal is "pick it up and place it precisely in location B", then we need to think further. Can the gripper rotate? Can it regrasp? The horizon grows.

I need to run an ablation where we compare shallow search (one-step) versus deeper search (five-step) on [[Grasp success table]], but I suspect we won't see much difference until the object is harder or the task is more complex. Tom keeps asking about this.

## World model 能不能 plan

> 一个模型能 plan 吗?

这是 [[AlphaGo and world models]] 讨论的问题。AlphaGo 学会了 Go 的规则隐式地（通过自玩的数据），然后在这个 learned model 上做蒙特卡罗树搜索。但 AlphaGo 的模型是完全确定性的（给定位置，下一步是啥就是啥）。Our gripper world model is not. And we're not doing tree search; we're just unrolling.

I think the world model can help plan in a weaker sense. It can tell us: "given this grasp attempt, here's what I expect the pressure sensors to read, here's what the image will look like, here's the probability the gripper slips." That's useful for discriminating between candidates. But actually planning a sequence of actions, like "first grasp here, then rotate, then regrasp there" - 这需要 the model to be not just accurate but actionable, and we're not there.

也许问题是我们在问 wrong question. We should ask: what does the world model need to predict to be useful for grasp selection? Not "full next-step accuracy" but "will this grasp succeed yes or no." That's a coarser target. [[World model 接口]] currently streams images and pressures; maybe we need a separate head that just outputs success probability.

## Probably nonsense but

Sometimes when I'm running at night, thinking about this, I wonder: is the whole analogy to [[围棋与规划#可以写成博客吗]] actually helpful or just seductive? Go is beautiful and solved (well, approximately) and people understand it. Grasping is messy. The comparison makes the problem feel like it has a clear solution structure, which it might not.

也可能是 I'm just tired from the half-marathon training and need to stop overthinking. Jess said yesterday "you always find these metaphors and then spend two weeks chasing them." Fair. But sometimes a metaphor breaks open something real, and sometimes it's just a metaphor.

Anyway. Need to talk to Okafor about the search depth ablation and whether we should build a separate success head on the model.
