---
tags:
  - code/python
  - code/pytorch
---

# 今天 debug 了一整天

## 早上

早上 9 点开会的时候就有点不对劲。Tom 说 replay buffer 里的数据好像有问题，policy 在 training 时候 loss 下降得很快，但是一放到机器人上就完全不行。我当时还在喝茶，没太当回事，以为是他的 network architecture 的问题。

结果一进实验室，Priya 也说她的 gripper 项目也出现了类似的情况。数据在模型里看起来完全正常，但推理结果完全错误。这时候我意识到不是他们的代码问题。

我拉了一份最近的 replay buffer 出来，开始看数据结构。shape 都对，dtype 都对，数值范围也合理。但就是有什么地方不对。早上花了两个小时光在这个上面，什么都没找到。

## Afternoon

下午和 Okafor 开了个小会，他建议我从 data loader 的角度去看。我就开始 trace 从保存 buffer 到喂给 model 的整个过程。

写了个简单的 script 来检查中间每一步的数据，准备好了一堆 print statements 和 assertions。这个过程其实挺无聊的 - 就是一步步看数据有没有被意外地改变。

但是让我想起来之前的一个教训，[[the off-by-one frame#Feeling]]，那次也是看起来很 innocent 的地方其实隐藏着很深的 bug。所以这次我特别小心。

下午 3 点左右开始怀疑 dtype casting。我们的 observation 是从不同的 source 来的 - 有些是 float32，有些是 uint8（图片），有些是 int64（action indices）。当所有这些东西被堆到一个 numpy array 里的时候...

等等。

```python
# 这是关键的几行
obs_stacked = np.concatenate([
    rgb_image,           # uint8, shape (H, W, 3)
    depth_image,         # float32, shape (H, W)
    proprio_state        # float64, shape (7,)
])
```

当你把不同 dtype 的 array concatenate 的时候，numpy 会自动 cast 到最高的 dtype。但问题是...我们的 depth 原本是 float32，在这个过程中被 promote 到了 float64。然后当这个东西被写进 buffer 的时候，有个地方偷偷地把它又 cast 回 float32，但是 rounding error 累积了。

实际上不对。我又看了一遍，发现真正的问题在这儿：

```python
# buffer save
buffer[i] = np.array([rgb, depth, action], dtype=object)

# buffer load
loaded = buffer[i].astype(np.float32)  # <- 这是问题
```

rgb 本身是 uint8，直接 astype float32 会导致值域完全错误。255 会变成 255.0，但 normalized 的时候还是按照原来的假设来处理。

> [!warning]
> Silent dtype casting 是最难 debug 的。一切都看起来合理，numbers 都在预期的范围内，但最后模型学的就是错的东西。

我之前读过关于 [[numpy broadcasting gotchas]] 的笔记，想到其实 dtype casting 也是类似的问题 - 都是那种会 silently 发生，不会 raise error，但会导致整个逻辑崩溃的东西。

## 找到了

最后真正的罪魁祸首其实更简单：在 replay buffer 的 __getitem__ 里有一行

```python
return torch.from_numpy(self.data[idx]).float()
```

这个 .float() 会把所有东西 cast 到 float32，包括那些本应该是 uint8 的图片数据。然后在 model 的输入 layer 里，我们有个假设说图片是 0-255 range 的，但这时候它们已经是 0.0-255.0 的 float 了。然后 normalization 就完全乱套了。

找到这个 bug 花了将近 6 个小时。整天都在追踪一个 silently happening 的 type conversion。

## Lessons

1. **Always be explicit about dtype**。永远不要依赖 numpy 的自动 casting。写代码的时候要明确说明每个 array 应该是什么 dtype，然后在关键的地方加 assert。

2. **数据流的每一步都要 log**。不管看起来多 trivial，从 save 到 load 到 model input，每一步都应该有 assertion 来检查 shape 和 dtype。

3. Silent bugs 是最毒的。Error message 至少会告诉你哪里出问题了。但是 dtype casting 这种，模型还能训练，loss 还能下降，就是学的都是错的东西。

下周要重新跑一遍所有的 experiments。想想这一整天就要这样浪费了。

还好周日可以给爸妈打个电话，转移一下注意力。也许今晚可以弹会儿吉他。
