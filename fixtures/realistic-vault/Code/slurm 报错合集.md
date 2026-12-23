---
id: eensvhmt5w
---

## 常见 errors

**invalid account**
遇到过几次，通常是 sbatch 用的 account 名字写错了或者没权限。检查 `sacctmgr show account` 看实际可用的 account。有时候实验室换了 billing code，要跟 Marta 确认新的 account 名字。

**QOSMaxGRESPerUser**
这个 error 的意思是超过了 QOS 对单用户 GPU 的上限。查一下 `sinfo -o "%R"` 看各个 partition 的限制。如果在跑 [[slurm array jobs]] sweep，记得用 `--array=1-24%6` 这样的写法来 throttle，不要一次提交 24 个 job 都等着 GPU。

**Dependency cycle detected**
写 `--dependency=afterok:jobid` 的时候出现过。检查依赖链，确保没有 A 依赖 B，B 又依赖 A 的情况。

**QOSMaxNodePerUser**
节点数超限。看起来实验室对计算资源有紧控制，这时候要想想是不是真的需要那么多节点，还是改改代码让 batch size 更大一点。

| Error | Usual cause | Quick fix |
|-------|------------|-----------|
| invalid account | 拼写错或没权限 | 问 Marta 或查 `sacctmgr` |
| QOSMaxGRESPerUser | GPU 超限 | 用 array throttle |
| time limit exceeded | walltime 设得太短 | `--time=HH:MM:SS` 改大点 |
| Job violates accounting policy | 资源申请有问题 | 检查 account/partition/QOS 组合 |

## Fixes

最实用的是写 wrapper script，先 `module load cuda/12.0` 再跑程序，避免每次 sbatch 都要记这些细节。参考 [[cluster etiquette]]，不要在 compute nodes 上做预处理，数据放 scratch 的时候要记得清理。

```bash
#!/bin/bash
#SBATCH --account=robotics
#SBATCH --partition=gpu
#SBATCH --gres=gpu:1
#SBATCH --time=02:00:00
#SBATCH --qos=normal

module load cuda/12.0
cd $SCRATCH/project
python train.py --seed $1
```

## 还没搞懂的

QOS 的 billing weight 是怎么算的。Tom 说 priority 和 QOS 的交互很复杂，有时候低 priority job 反而先跑。应该找个时间问问 Dr Okafor。

还有 `scontrol show job` 输出的那些字段，特别是 `OverSubscribe` 和 `Contiguous` 的意思。#code/tools

#code/tools
