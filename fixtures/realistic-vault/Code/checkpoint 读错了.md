## What happened

Monday morning 到 Wednesday afternoon,损失曲线看起来好到不真实,evaluation metrics都在往下掉。一直以为是新的 soft gripper architecture 总算起效了,打算周五讲给 Dr Okafor 听。

结果 Priya 问了一句"你那个 checkpoint 来自哪个 run",我才意识到脚本一直在加载一个旧目录里的 checkpoint, , 不是当周的实验,是上个月的。那个月我们用的参数完全不同,model 结构也改过。脚本里没有 hard-coded 路径,但有个 fallback 逻辑,当新目录不存在时就往上找。我没注意到 eval 命令是从错的 checkpoint 读的。

浪费了整整两天半。

## 怎么发现的

重新跑一遍后发现数字复现不了。看 tensorboard logs 才发现 model weights 和预期不符。然后查 checkpoint 的 modification time 和文件大小,一对比, , 完全是旧的。

> [!warning]
> Checkpoints 有相同的命名约定但来自不同 runs 时特别危险。一眼看不出区别。

涉及 [[实验记录 workflow]] 的问题:我的 config yaml 里记了 checkpoint 路径,但没记 checkpoint 本身的 hash 或版本号。

## Fix

现在每次 eval 都在日志里写下 checkpoint 的 SHA256 hash。这样即使路径错了,看日志也能马上发现。

```python
import hashlib

def log_checkpoint_hash(ckpt_path, logger):
    with open(ckpt_path, 'rb') as f:
        h = hashlib.sha256(f.read()).hexdigest()
    logger.info(f"Loaded checkpoint {ckpt_path} (hash: {h[:8]})")
```

#code #code/pytorch

也改了 fallback 逻辑,现在找不到 checkpoint 直接崩溃,不会偷偷用旧的。和 [[reproducibility seeds]] 一样,这些细节很烦但能救命。

下次选 checkpoint 的时候记得看 [[Checkpoint selection|checkpoint selection]] 的笔记, , 本来就不该只看 training loss,应该看 val set 上的 open-loop error at horizon 20。这次的问题不在选择逻辑,但好习惯能防止更多的坑。

相关：[[loss is NaN]]
