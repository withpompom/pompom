---
id: 0etxa9pmv4
tags:
  - code/python
---

# Wei 的 code review

## Overall

Wei 的 PR 想法不错,gripper control 那部分的架构改得有道理。但是 global state 到处都是,测试也很薄弱。他在认真做,只是需要指导。[[Wei visiting student]]

> "Code review 是教学的机会,不是挑剔"

得温和一点。他英文不是母语,Mandarin feedback 会更清楚,但也要看他舒不舒服。

## 具体问题

- [ ] Motor controller 有一个全局的 `_current_state` dict,跨函数修改,没有 lock。concurrent execution 会爆炸。改成 class 属性会好一些
- [ ] Test coverage 很低。那个 `test_gripper.py` 只测了 happy path
  - 需要加 [[pytest fixtures]] 对象池来重复用 mock gripper
  - parametrised tests 对不同 pressure 值测试
- [ ] Import 顺序乱了,需要 [[pre-commit hooks]] check 一下
- [ ] Docstring 只有三个函数有,其他的都没

要改的东西不多,但这些都是 good practice,得养成习惯。

## How to say it

一对一讲比较好。他在 group meetings 里很安静,公开反馈可能会紧张。

写两版 comment:
1. 英文,technical 的部分,`motor_state` 怎么重构之类
2. 中文,解释为什么要这样改。比如"global state 在测试的时候会互相干扰,隔离会更清楚"

要强调这是很正常的新手问题。提一下 refactor gripper 模块的时候他学到 pytest fixtures 和 pre-commit 有多重要。

- [x] 先自己试过他的代码
- [x] 找两个 positive 点说清楚了
- [ ] 约时间讲 feedback
- [ ] 给他改过以后再 merge
