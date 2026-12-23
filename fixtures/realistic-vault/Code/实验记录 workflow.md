---
id: fm7n778g7n
tags:
  - code/tools
  - code/python
---

## 目录结构

每个实验跑出来就建一个文件夹。命名方式是 `experiment_YYYYMMDD_description`，比如 `experiment_20240915_gripper_learned_model_v2`。这样能快速按时间扫一遍，也容易找最近的东西。

文件夹里的结构一样：

```
experiment_20240915_gripper_learned_model_v2/
├── config.yaml
├── git_hash.txt
├── results.md
├── checkpoints/
├── logs/
└── plots/
```

logs 里放 wandb 的链接或者 tensorboard events。checkpoints 存模型。plots 是我手工画的图或者脚本生成的。results.md 就是实验总结，一开始跑的时候就写着，不然到周五会忘掉细节。

Tom 最开始学这套时有点困惑，现在好多了。Priya 用得也是一样的结构，这样看彼此的实验比较快。

## Config and git hash

Config 必须是 yaml。从 tyro 开始我就不用 Hydra 了，[[hydra or dataclasses]] 的那些理由都试过。dataclass + tyro 清爽多了，尤其是改参数的时候不需要记 Hydra 的语法。Config 里放所有能改的东西：learning rate, batch size, model architecture，一切。能复现的前提就是这个 config 要完整。

Git hash 很关键。跑实验的时候第一件事是：

```bash
git rev-parse HEAD > git_hash.txt
```

三个月后回来看结果，能直接 checkout 到那个版本。有几次 config 一样但代码改了，结果完全不同，就是因为没有 git hash。现在强制自己每次都记。

有些实验需要 sweep，[[wandb sweeps]] 的那套配置就单独存在 `config_sweep.yaml` 里，方便批量跑的时候改参数范围。

关于 reproducibility，[[reproducibility seeds#Determinism cost]] 那个 helper 函数我直接 paste 进每个项目。PyTorch 的随机数不是小事，worker seed、cudnn determinism 这些坑都踩过。有时候打开 determinism 会慢 20% 左右，但大多数时候值得。

## 每周整理

周五下班前（或者周末咖啡时间）整理一遍本周的实验。动作很简单：

- [ ] 每个 results.md 补完最后的想法
- [x] 画几张对比图，看哪个跑得最好
- [ ] 更新主项目的 README，记下这周哪个 config 值得继续迭代
- [ ] 备份关键的 checkpoint

有一张表格在项目 wiki 里，汇总近两个月的主要实验：

| Date | Experiment | Config | Best metric | Notes |
|------|-----------|--------|-------------|-------|
| 2024-09-15 | gripper_learned_model_v2 | lr=1e-4, horizon=32 | loss=0.018 | Soft gripper, good convergence |
| 2024-09-08 | gripper_learned_model_v1 | lr=1e-3, horizon=16 | loss=0.035 | Baseline, too high variance |
| 2024-09-01 | world_model_depth | lr=5e-4, horizon=24 | AUC=0.92 | 小雨 建议改这个参数 |

这样做的好处是，三个月后要写论文或者给 Dr. Okafor 汇报进度，不需要重新跑一遍，直接看表格就知道哪条路走得对。

整理的时候经常发现某些结论其实早就试过了，只是没有文档化。这样浪费时间。现在 results.md 不管多简短都要写，至少要有一句话说为什么这个配置没有继续迭代下去。

## What still annoys me

Log 管理还是有点乱。Wandb 很好用，但有时候网络不稳或者 sweep 跑崩了，日志丢了。现在要求 local 必须也存一份 json，但这样磁盘吃得很快。研究室的 storage 也不是无限的。

另一个问题是参数命名。有时候 model.yaml 和 training.yaml 分开存，有时候合在一起，每次都得想一遍逻辑。Wei 上次问我为什么这样分组，我自己也说不清。应该定一个标准。

还有 checkpoint 太多了。Some runs 生成 100+ 的中间 checkpoint，删的时候又舍不得。应该写个脚本只保留 top-5 by validation loss 的，其他都删。

Code cleanup 也常被拖累。实验跑完了，急着整理结果，config 里的死代码一直在那。下次 review 的时候才发现 `# TODO: remove this hack`。得养成习惯，实验完了第一件事就是清理一遍代码，不然 git log 会变成垃圾。

最后一个：不同项目的 config schema 有时候冲突。Gripper project 的 model 参数和 world model 的命名有点重叠，有几次 merge 代码的时候差点搞混。应该加一个 top-level namespace。
