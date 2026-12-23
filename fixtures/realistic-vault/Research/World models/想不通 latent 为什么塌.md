---
id: n6f7fe2w6w
tags:
  - research/world-models/latent
---

# 想不通 latent 为什么塌

## 现象

Dataset 1 训练得很干净，latent representation 没问题。但 dataset 2 一换，posterior variance 直接掉到接近 0，decoder 就开始 ignore latent。完全是 [[Representation collapse#Symptoms]] 的标志。最气的是 hyperparameters 一样，architecture 也没改。所以一定是 data 的问题。

## 我的猜测

Lighting. Dataset 2 的照明条件完全不同, , 背景更亮，阴影更强。Model 可能很容易就学会用 deterministic 的 lighting features 去预测下一帧，根本不需要 latent。why bother?

或者 action scale. Dataset 1 的机器人动作比较大，变化明显。Dataset 2 微调得很细，也许 pixel-level prediction 不需要很多 abstraction?

数据量太小也可能。Dataset 2 只有大概 8k frames，Dataset 1 有 40k。When the model can memorize, why learn a proper latent?

试过 free bits 和 KL warmup，没什么用。Maybe 根本的问题不是 KL 系数。试过 stop-gradient on encoder，效果不好。需要重新想想。

## Next step

先把两个 dataset 的统计特性对比一下, , variance of frames, action magnitude distribution, 照度分布。Maybe 做个 simple baseline，只用 deterministic encoder 看能得到多少 RMSE。如果 deterministic 的结果其实已经够好，那就说明 latent 确实没必要。

然后试试加噪声到 observations，force model 去学更 robust 的 representation。或者给 dataset 2 加一些 augmentation。

周日给 Mom 打个电话的时候想想，有时候换个脑子反而能看清。现在盯得太久了。
