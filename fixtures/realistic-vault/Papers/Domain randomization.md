---
tags:
  - paper
  - research/robot-learning
authors: Tobin et al.
year: 2017
venue: IROS
read: 2024-06-10
---

# Domain randomization

## Idea

Tobin et al.'s basic move: randomize textures, colours, lighting in simulation during training so the policy doesn't overfit to sim appearance. Then at test time on real robots, the real world is just another random instance. 很聪明，简单有效。

The math is straightforward. You can't model every photorealistic detail, so instead you make the policy invariant to visual variation by seeing enough variation in training. Works for tasks where the actual control problem, contact dynamics, friction coefficients, is roughly correct in sim. 纹理不对没关系，只要学会了抓取的物理就行。

Related to broader [[Domain randomisation]] thinking: you're not just randomizing textures but also lighting, camera pose, sometimes object geometry. The idea generalizes.

## Results

Works surprisingly well for rigid body manipulation. [[Dactyl 灵巧手]] was the extreme example, 13k years of sim experience with massive randomization, and it transferred to real Rubik's cubes. That still feels like overkill to me, and I'm skeptical they could reproduce it now, but the core principle held.

For vision-based manipulation where the gripper itself is stable and contacts are predictable, domain randomization has been a reliable trick. 硬抓手比较好用这个方法。

## 软体 problem

Soft grippers break this. The problem: randomizing textures doesn't help if the real soft material's compliance, hysteresis, and deformation are fundamentally different from sim. We can randomize the Poisson ratio, material damping, whatever, but the actuator nonlinearity and air leakage in real pneumatic systems 这些特性很难在sim里模拟准确。

And contact for soft bodies isn't just friction coefficient. It's the whole deformation field. Our gripper might wrap around an object completely differently in reality than in any simulated instance we generated, no matter how much we randomized.

[[Soft grippers review 软体抓手]] has some discussion of this. The sensor feedback loop is messier too. Randomizing appearance doesn't help if you're flying blind on proprioception.

我觉得对于软体，domain randomization is a good starting point but insufficient. We probably need actual fine-tuning on real data, or much better 模型.

See also [[Sim2Real reading list]].
