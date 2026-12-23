---
tags:
  - paper
authors: "Loshchilov, Hutter"
year: 2019
venue: ICLR
---

# AdamW

关键点：weight decay 和 adaptive gradient step 是分离的。在 Adam 里直接加 L2 regularization $\lambda \|w\|^2$ 其实不等于 true weight decay - you're penalizing based on the adaptive learning rate, which is wrong.

AdamW 做的就是 decouple: gradient update 用 adaptive rates，但 weight decay 用固定的乘法因子

$$w_{t+1} = w_t - \eta m_t / \sqrt{v_t} - \lambda w_t$$

这个对大模型特别重要。See [[ViT]] - 那些东西都用 AdamW，如果用错了 optimizer 可能效果会差很多。

Loshchilov & Hutter, 2019. 记得下次给 Tom 看看他的训练 script.
