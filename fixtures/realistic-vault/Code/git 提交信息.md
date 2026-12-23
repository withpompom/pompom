---
id: mzgzza7y5a
tags:
  - code/tools
---

当下的规则：
- 必须用 imperative 开头，present tense。不是 "fixed bug"，是 "Fix bug"
- 一行以内，不超过 50 字符。逼自己写得清楚
- 不要再有 "fix stuff" 这种无意义的 commits。要么说清楚 fix 什么，要么就不 commit

看了别人的仓库，好的例子：
- Add soft gripper calibration routine
- Refactor model loader for batch processing
- Remove deprecated numpy warning

配上 [[pre-commit hooks]] 来自动检查，省得事后才发现写得垃圾。
