---
id: wtke6wrgad
tags:
  - code
  - code/tools
---

## Analogies that worked

The one that finally clicked for Sam: git is like keeping drafts of your writing, but you can see every version, jump between them, and merge different versions together. 不是覆盖，是记录。He was thinking of it as Save vs Save As, which was completely wrong.

Also told him: branches are like parallel universes for your code. You can experiment in one without breaking the main one. 他觉得这个比喻还不错。The branch metaphor stuck better than talking about pointers and commit hashes.

For merge conflicts, I said: "你们俩同时改了同一行。Git 不知道该信谁。" He got that immediately. Treated it less like an error and more like 'oh right, we both touched this.'

## 他卡住的地方

Checkout vs reset - he kept confusing them. I need to write clearer docs for himself on this one. Reset changes what HEAD points to; checkout just moves you there.

Also, he absolutely will not remember `git add` before commit. Keeps writing code, then wondering why his changes didn't save. 有点像 staging 的概念对初学者太隐晦了。

Interactive rebase absolutely terrifies him. Fair enough - I've had my own git rebase panic moments. Not teaching that yet. He just needs linear history for flashcard code anyway.

Push/pull confused him until I said: pull = download + merge. push = upload. Obvious in retrospect but he was thinking of them as symmetric operations.

## Cheat card for him

```
git init                    # 开始新项目
git add <file>              # 准备提交
git commit -m "message"     # 保存这个版本
git branch <name>           # 创建平行宇宙
git checkout <branch>       # 切换宇宙
git merge <branch>          # 融合两个宇宙
git log                      # 看历史
git push origin main        # 上传到网络
git pull origin main        # 下载最新版本
```

Still need to make him a proper cheat sheet for commit messages - his first attempts were painful 'fixed stuff and things' commits. Also thinking about showing him [[git worktree]] once he has one solid project, so he can keep a stable eval version running while experimenting.

For now, small wins. He got a working flashcard repo and didn't panic when git yelled at him once. That's success.

See also: [[git 提交信息]], [[git rebase panic]], [[Sam Mandarin flashcards|sam Mandarin flashcards]]
