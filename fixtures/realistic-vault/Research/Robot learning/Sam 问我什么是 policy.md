---
tags:
  - research/robot-learning
---

## 他的问题

Sam watched me working on policy gradients last week and asked: "What actually is a policy? You say it all the time but I don't know what you mean." Fair enough - I use the word constantly without thinking about it.

## 我的解释

Tried to explain it simply. A policy is basically a 策略 - a rule or mapping that tells the robot what to do given what it sees. Input is the state (camera image, joint angles, whatever), output is the action (move left, grasp harder, release). That's it.

策略 works pretty well in Mandarin actually. Better than some translations we use. I told him: 就像你看到一个球滚过来，你的脑子立刻决定要躲还是要接。那个决定的过程就是你的 policy.

The tricky part is learning a good policy. In my work we're doing it from demonstrations or from trial-and-error with reward signals. With demonstrations it's harder than it sounds - see [[模仿学习为什么难]] - because the robot needs to figure out what the person was actually trying to do, not just copy their movements.

I mentioned that sometimes the policy is deterministic (always the same action for the same state) and sometimes stochastic (randomly one of several actions), and Sam asked why you'd ever want randomness. Good question. I said: imagine playing Go - you don't play the same move every time in the same position, sometimes you explore. Strategy space is huge.

He seemed satisfied. Then asked if it's like what I'd explained about world models before sam asked what. Sort of - a policy is a strategy for action, but a world model is the robot's internal simulator of what happens next. Different things but you need both.

## Words to teach him

- **policy** - 策略
- **state** - 状态
- **action** - 动作
- **deterministic** - 确定的
- **stochastic** - 随机的

Should get him the [[强化学习名词表]] when he's ready for deeper stuff.

See also: [[Sam asked what a world model is|sam asked what]]
