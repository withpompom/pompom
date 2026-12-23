---
id: 8n7ehb6097
tags:
  - work/admin
---

# 集群 cluster 笔记

## 常用命令

基本的都在 [[SLURM basics]] 里了。但这里记一下我自己最常用的快捷方式。

```bash
squeue -u qlin --format="%i %T %M %N"
sinfo -N
scancel JOBID
```

Check job status 的时候用 `-u qlin` 就够了，不用全部 queue。`sinfo -N` 看节点状态很方便，特别是 GPU 节点。如果 job 跑得有点奇怪，直接 `scancel` 重新来，不值得 debug cluster 的问题。

Submission 的时候要记得 `--gres=gpu:1` 或者 `--gres=gpu:2`，不然默认没有 GPU。我老是忘记这个。还有 `--mem=32G` 一定要估准，不然 OOM killed。

Wei 经常 submit 特别大的 sweep 任务。要提醒他看看 [[GPU quota]]。我们组一次最多 8 块 GPU，现在 Tom 的 baseline experiments 占了 4 块。array job 应该分批 submit，不要一次全扔进去。

## Job 为什么挂了

**晚上 jobs 死机很烦**。大概是 11pm 左右系统会 restart something，或者电源管理有问题。如果 job 是 long-running 的，最好不要在傍晚 submit。宁可等到早上或者 queue overnight，但要设好 time limit。

**GPU memory 爆了**最常见。模型 load 进去占了 16G，然后 batch processing 的时候又要额外空间，就炸了。用 `nvidia-smi` 时常看一下。跑实验前先在小数据上 dry run，确保不会 OOM。

**Timeout 也有**。SLURM 默认是 10 分钟还是什么？反正 long job 一定要设 `--time=08:00:00`（8 小时）或者更长。我们的 gripper simulation 有时候要 6-7 小时。

**Disk quota 满了的时候 job 也会诡异地挂**。logs 写不进去，checkpoint 保存失败，然后 Python 给你一个莫名其妙的 error。定期清理 `/tmp/` 和 old checkpoint。

Marta 说过 scratch space 是临时的，会定期清，所以长期数据一定要存在 project directory。我现在把所有 raw data 和 checkpoints 都放在 `/project/qlin/` 下面。

## 存储 and 备份

**这很重要**。Cluster 的存储不是 backup。我有两次差点丢数据。

Home directory 有备份，但比较小，只有 50GB 还是多少。Project space 更大一点但不确定有没有备份。关键的 code 和 model weights 一定要 push to GitHub（private repo）。

实验的中间结果（log，intermediate checkpoint）可以放 scratch，反正会清。但最终的 trained model 一定要复制下来。我现在用 external hard drive backup 重要的东西，用 rsync：

```bash
rsync -avz qlin@cluster:/project/qlin/models/gripper_v2/ ~/backup/gripper_v2/
```

样本图片和标注数据也要备份。特别是自己标的东西，丢不起。

Sam 说我应该用 cloud storage，但 lab 的网络可能会有限制。还是本地 backup 比较保险。

## Ask IT

集群有问题的时候 contact 谁？用 cluster 账号登不进去是 IT 的事，但 SLURM 的问题可能要问 Marta or Dr Okafor。

**TODO**：问清楚 GPU quota 的规则。Tom 的 baseline 实验什么时候结束？能不能优先级排队？

Queue 等待时间最近特别长，可能整个 lab 都在跑东西。要不要申请更多资源？或者把 low-priority jobs queue 到夜间，这样白天 interactive work 更快。

问一下能不能增加 project space 的 storage quota。现在接近满了，raw data 又多。
