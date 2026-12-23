---
tags:
  - paper
authors: Vaswani et al.
year: 2017
venue: NeurIPS
read: 2024-06-02
---

# Attention Is All You Need

## Summary

Re-read the Vaswani et al. 2017 paper. 还是觉得这篇写得很清楚，transformer 的核心就是放弃 recurrence，用 self-attention 做 sequence-to-sequence。多头注意力（multi-head）让模型在不同的 representation subspace 里学东西，instead of 一个 bottleneck。

关键洞察：不需要 CNN 或 RNN 的 inductive bias，纯粹 attention + positional encoding 就够了。对我们的世界模型工作很有启发 - 能否用类似的方式来处理 robot state sequences？

- [x] Read sections 3.1-3.3 carefully
- [ ] Work through the positional encoding more carefully
- [x] Think about how this applies to manipulation

## Shapes 推导

Multi-head attention 的形状推导。假设 batch size $B$，sequence length $T$，embedding dim $d_{model} = 512$，number of heads $h = 8$，所以 $d_k = d_v = d_{model} / h = 64$。

Input $Q, K, V$ 的形状都是 $(B, T, d_{model})$。Linear projection 到每个 head：
- $Q^{(i)} = (B, T, d_k)$
- $K^{(i)} = (B, T, d_k)$  
- $V^{(i)} = (B, T, d_v)$

然后计算 attention weights:

$$\text{Attention}(Q, K, V) = \text{softmax}\left(\frac{QK^T}{\sqrt{d_k}}\right)V$$

$QK^T$ 是 $(B, T, d_k) \times (B, d_k, T) = (B, T, T)$，除以 $\sqrt{d_k}$ 再 softmax。最后乘以 $V$ 得 $(B, T, d_v)$。

为什么除以 $\sqrt{d_k}$？如果 $d_k$ 很大，$QK^T$ 的值会很大，softmax 就会很 sharp，梯度很小。Scaling stabilizes 训练。

Concatenate 所有 head 的输出，再过一个 linear layer 回到 $d_{model}$。

```python
def multi_head_attention(Q, K, V, d_k, num_heads):
    # Q, K, V shape: (B, T, d_model)
    B, T, d_model = Q.shape
    Q = Q.reshape(B, T, num_heads, d_k).transpose(0, 2, 1, 3)
    K = K.reshape(B, T, num_heads, d_k).transpose(0, 2, 1, 3)
    V = V.reshape(B, T, num_heads, d_k).transpose(0, 2, 1, 3)
    
    scores = torch.matmul(Q, K.transpose(-2, -1)) / math.sqrt(d_k)
    attn = torch.softmax(scores, dim=-1)
    out = torch.matmul(attn, V)
    # out shape: (B, num_heads, T, d_v)
    return out.transpose(1, 2).reshape(B, T, d_model)
```

## Why it matters for robotics

Transformer 的 parallel computation 很快，比 RNN 好很多。For learned world models - 我们想用 transformer 来 predict $x_{t+1}$ given action history and observations，能否像 [[Decision Transformer|decision Transformer]] 那样 condition on returns，或者像 [[ACT and ALOHA]] 那样处理 action chunks？

关键问题：long sequences 的 memory 和 computation。Soft gripper 的传感器数据很高维，如果要 attend over 整个 trajectory，可能会很贵。也许可以用 local attention 或者 hierarchical 的方式。

小雨 说过要试试 linformer，看能不能减少 quadratic 的复杂度。下周讨论一下。
