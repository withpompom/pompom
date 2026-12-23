---
tags:
  - code/tools
---

## What happened

Mucked up the gripper-control branch doing an interactive rebase against main. Was trying to squash some commits and got confused with the pick/squash markers. Hit a merge conflict midway through and panicked, did `git rebase --abort` but somehow ended up with HEAD pointing at some detached commit from three rebases ago. The branch ref was still there but pointing to the wrong place. Lost about 6 commits of work on the soft gripper contact model. Properly annoyed with myself.

## Reflog rescue

`git reflog` saved me. Ran it and could see the whole history of where HEAD had been:

```
$ git reflog
a7f3c2e HEAD@{0}: rebase (abort): returning to refs/heads/gripper-control
5d2e1af HEAD@{1}: rebase (start): checkout main
b4c9a8f HEAD@{2}: commit: tweak sensor threshold logic
9e1d4c3 HEAD@{3}: commit: add contact detection to gripper model
```

The commits were still in the object database, just orphaned. Recovered the branch with:

```bash
git reset --hard b4c9a8f
git branch -f gripper-control
git checkout gripper-control
```

Then verified with `git log --oneline -10` that all the commits were back. The work wasn't actually lost, just unreachable from the branch pointer.

> [!warning]
> Don't panic and force-push immediately after a rebase disaster. The commits are still there for at least 30 days (default reflog expiry).

## Rules for myself

- Use [[git worktree]] for experimental rebasing on a copy of the branch, not on the main checkout. Keeps things safer.
- Set up [[pre-commit hooks]] properly so I catch structural issues before committing messy snapshots that need rebasing later.
- Test interactive rebases on a throwaway branch first if more than 5 commits are involved.
- Actually read the rebase summary before confirming. Stop skimming it.
