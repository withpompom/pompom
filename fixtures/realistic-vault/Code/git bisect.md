Found the gripper controller test break in 7 commits, could've been faster. Next time use bisect run instead of stepping through manually.

```bash
git bisect run ./test_gripper.sh
```

Recipe: start bisect, mark bad/good, write a test script that exits 0 on pass and non-zero on fail, then run the command above. Done. See [[git rebase panic#Reflog rescue]] if you mess up the bisect history.

#code #code/tools
