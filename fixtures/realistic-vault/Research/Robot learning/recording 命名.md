Recording 命名规范，终于要把这事儿搞定了。格式: `YYYYMMDD_task_operator_take##.mp4`

例子: `20250115_pour_qiao_03.mp4` or `20250115_reach_wei_01.mp4`

这样 dataset 才不会变成一团乱麻，之前那些混乱的命名 #research/robot-learning 害我浪费了太多时间找文件。operator 就是 qiao/priya/tom/wei，task 是 pour/reach/stack/push，take number 很重要因为每个任务会录多遍。

记得 [[Dataset format conversion]] 的时候需要用这个命名从原始文件名提取 metadata。

当然了，还要在 README 里写清楚规范，不然过两周 Tom 肯定又会随便取名。
