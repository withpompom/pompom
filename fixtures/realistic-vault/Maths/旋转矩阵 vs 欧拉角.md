## Gimbal lock 是什么

欧拉角用三个角度 (yaw, pitch, roll) 表示旋转，直观易懂，但有个致命问题：gimbal lock。当中间的 pitch 角等于 ±90° 时，第一个和第三个旋转轴变成平行的，你会丢掉一个自由度。只剩两个独立的旋转，无法表示所有可能的方向。

数学上讲，这是 $SO(3)$ 群的参数化 singular point。在这些奇异点处，Jacobian 矩阵退化了。对机器人来说很糟糕，因为你可能正好需要那个方向。比如抓取物体时，gripper 的 pitch 很容易接近 90°。

## 旋转矩阵的约束

用一个 $3 \times 3$ 矩阵 $R$ 表示旋转就没有这个问题。但代价是浪费数据：只有 3 个自由度，却用了 9 个数字。

旋转矩阵必须满足两个约束条件：

| 约束 | 含义 | 公式 |
|------|------|------|
| 正交性 | 列向量两两垂直，模长为 1 | $R^T R = I$ |
| 行列式为 1 | 保持手性，不反转 | $\det(R) = 1$ |

这 6 个约束 ($R^T R = I$ 给出 6 个独立方程，$\det(R) = 1$ 是第 7 个，但只有 3 个是独立的... 算不太清，anyway) 就把自由度从 9 减到 3。

我记不住细节，但有个 mnemonic：orthogonal 意思是 columns stay perpendicular - 就想象三个列向量互相垂直，都是单位长。一旦你规定了这个，旋转就唯一确定了。

## Which one to use

对于存储和 offline 计算，矩阵好些。没有奇异点，代数性质清晰。但 9 个数浪费空间，而且如果你要做插值或小扰动，quaternions 其实更优雅 (见 [[SO(3) vs quaternions]])。

我的 pipeline：存 quaternions (紧凑，参数化干净)，但计算 forward kinematics 和 Jacobians 时转成矩阵。代数运算用矩阵，梯度下降用 tangent space perturbations (见 [[Lie groups for rotations]])。

实践中就看你的系统离奇异点有多近。If you're not hitting gimbal lock，欧拉角够用。但对于通用的机器人软件，matrices or quaternions，don't touch 欧拉角。

#maths #maths/linear-algebra
