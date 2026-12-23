---
tags:
  - research
  - todo
status: active
---

# grid search 太慢

## 问题 Problem

完全跑不动。这周尝试了 full grid on learning rates (1e-4, 5e-4, 1e-3, 5e-3), planning horizons (4, 8, 12, 16, 20, 24), 还有 layer dropout (0.1, 0.3, 0.5) - 这 72 个 configurations，每个需要三次 run，mean 和 variance，总共 216 次训练。按照 [[Compute budget]]，一个 transformer model 训练要 18 小时，这样需要 9 天的 GPU 时间。But we only have 4 A100s 共享，实际上排队要三周。Tom 那边还在跑 gripper dynamics，Priya 的 vision model 占了两块卡。三周根本等不了。

而且大部分 configurations 都是垃圾。前两天跑到 learning rate 1e-4，loss 一直没有下降，明显就是不行。为什么还要继续训练 18 小时，试完三次 run？太浪费了。

Dr Okafor 上次说 "be more ruthless with your hyperparameters"。好吧，starting today.

## Random search plan

改成 random search + early stopping。这是 standard practice，我之前其实知道，就是有点 lazy 没做。现在没选择。

Strategy:
- Sample 24 random configurations instead of grid (1/3 的计算量)
- Each run: stop after 50 epochs 最多。如果 validation loss 在 10 epochs 内没有改善，就 stop
- Priority: learning rate first (这个最敏感)，然后 horizon，然后 dropout
- Keep the best 4-5 runs，再跑完整 training (100 epochs)

已经写好了 random sampler，hyperparameter space 用 log-uniform for LR:

```python
import numpy as np
from scipy.stats import loguniform, uniform

def sample_config(n_samples=24):
    configs = []
    for _ in range(n_samples):
        config = {
            'lr': loguniform.rvs(1e-4, 5e-3),
            'horizon': int(uniform.rvs(4, 24)),
            'dropout': uniform.rvs(0.0, 0.5),
            'batch_size': np.random.choice([32, 64, 128])
        }
        configs.append(config)
    return configs
```

关于 [[Planning horizon sweep]]，已经知道 horizon 12 是最优的 (78% success)，所以可以 bias 一下 sampling，多采点 10-14 附近。不用再尝试 24，那个明显不行，errors compound 太厉害。

## Early stopping 规则

- Patience = 10 epochs: 如果 validation loss 没有 improvement 就停
- Min epochs = 15: 至少跑 15 个 epoch，不要太急
- Metric: 用 median trajectory success rate 在 validation set，100 rollouts，不用 loss (loss 在 stochastic model 里不太可靠)

这个比较重要，yesterday 跑 ablation 的时候看到一个 config validation loss 很低但实际 success rate 很烂，可能就是 loss 和真实 performance 有 mismatch。所以直接用 success rate。

试了 patience 15，太宽松。Patience 5 又太激进，容易停太早。Patience 10 应该差不多。

| Metric | Value | Notes |
|--------|-------|-------|
| Random samples | 24 | vs 72 grid |
| Max epochs (early stop) | 50 | stop if no improvement for 10 epochs |
| Top configs to full train | 4-5 | 100 epochs each |
| Total GPU time (estimate) | ~2 days | vs 3 weeks for grid |
| Time to first results | 12 hours | can see which directions work |

## Budget

按照新计划：

- [ ] Write up config sampling code (done)
- [ ] Run 24 random configs with early stopping (start Monday)
- [x] Discuss with Marta about GPU queue priorities
- [ ] Analyze results, pick top 4-5 (by Wed)
- [ ] Full train on selected configs (Thu-Fri)
- [ ] Write up ablation for paper (next week)

Timeline: Have solid hyperparameters by end of week. Then can focus on the actual gripper model improvements instead of 浪费时间 tuning.

Marta said 可以给我预留两块卡周一到周三的午间 (12-8pm UTC)，这样可以跑并行的 training 而不用等。Good enough.

剩下的 [[Compute budget]] 给 Priya 用，她的 vision model 快收敛了。

One more thing: 这次一定要 log 好 random seed，所有 config 和结果要存 CSV，不要又像上次一样乱成一团。
