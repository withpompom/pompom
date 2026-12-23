---
authors: "Levine, Finn, Darrell, Abbeel"
year: 2016
venue: JMLR
read: 2023-08-30
---

# Deep visuomotor policies

## Why this paper matters to me

Levine et al.'s work on end-to-end learning of visuomotor policies is one of those papers that fundamentally shifted how I think about the problem. I read it during my second year of the PhD when I was still stuck in the "surely we need better features" mindset. The paper was saying: no, learn the features. Learn everything from pixels to motor commands as one coherent optimization problem. That felt both obvious and radical at the time.

The specific contribution, guided policy search (GPS) with spatial softmax, showed a concrete path forward. It wasn't just theory. They trained a robot to perform manipulation tasks (pushing, grasping, basic assembly) by watching images and outputting joint torques directly. No hand-engineered features. No separate perception pipeline. Just pixels in, actions out. #paper #research/robot-learning

When I look at what we're doing now with learned world models and soft grippers, I can trace a line back to this work. It gave me permission to think in terms of end-to-end learning, even when the results were shaky.

## Guided policy search in plain words

The core idea of GPS is elegant once you untangle the math. You have two policies: a neural network policy that reads images, and a simpler trajectory optimization baseline (they used a linear-quadratic regulator, LQR, over a learned dynamics model).

The algorithm alternates between two phases:

1. Run the trajectory optimizer on a learned model to generate good trajectories. Make these trajectories smooth by fitting them locally.
2. Train the neural network to imitate those trajectories, using a KL divergence penalty to keep it from diverging too far.

Repeat. The neural network gradually takes over the job of trajectory optimization, but it's guided by the simpler method at each step. This is smarter than raw imitation learning because you're not imitating static demonstrations; you're imitating dynamically improving trajectories.

The math, in rough form:

$$\mathcal{L}(\theta) = -\mathbb{E}_{\tau \sim p_{\pi}}[\sum_t r(s_t, a_t)] + \lambda \text{KL}(q(a|s) \| p(a|s))$$

where $\theta$ are the network parameters, $q$ is the learned policy, $p$ is the guide (LQR-based), and $\lambda$ weights the KL constraint. It's a constrained optimization where you're pushing the neural network towards good behavior but not strangling it with the guide.

What I liked: the method doesn't require off-policy data or replay buffers in the way that [[PPO]] or other policy gradient methods do. It's more sample-efficient because of the trajectory optimization component.

## Spatial softmax

The other half of the paper, and possibly the more clever bit, was the spatial softmax layer for processing visual input. Standard approaches were using AlexNet features or even raw pixels reshaped. Levine proposed something different: compute a softmax over space, turning the feature map into a probability distribution, then extract the expected spatial coordinates of each feature.

If you have a feature map of shape $(H, W, C)$, for each channel $c$ you compute:

$$\text{coord}^c = \sum_{i,j} \sigma(F_{ij}^c) \cdot (i, j)$$

where $\sigma$ is softmax over spatial indices. So each channel collapses to its center-of-mass: a 2D coordinate. Then you concatenate all these coordinates into a fixed-length vector.

This is biologically plausible and computationally elegant. It's invariant to certain transformations and forces the network to learn localizable, interpretable features, keypoints, essentially. The gripper, the object edges, things the robot actually needs to know about.

It's not the most general representation, but for manipulation it's extremely sensible. I've gone back and forth on whether to use similar ideas in our soft gripper work, especially when we're trying to understand what the network attends to.

## Experiments

They demonstrated GPS on multiple tasks: pushing objects on a table, grasping novel objects, basic insertion. The results were convincing for 2012-era robotics, success rates in the 70-90% range on learned tasks, reasonable transfer to novel objects.

What impressed me most was not the raw numbers but the ablations. They showed that spatial softmax genuinely mattered; full convolutional features without that structure performed worse. They also showed the guided policy search component mattered, naive end-to-end training was more sample-inefficient.

The connection to subsequent work is clear. [[QT-Opt]] extends this to massive scale and off-policy learning. [[R3M]] asks: what if we had better visual representations from large-scale pretraining? Both are asking variations of the same question.

## What I would do differently now

Reading this paper now, I think about what's changed and what hasn't.

The spatial softmax idea feels a bit dated given modern attention mechanisms. I would probably want to explore learned keypoint discovery or even just use a vision transformer backbone, but honestly, for manipulation in controlled settings, the simplicity of spatial softmax is still appealing.

More importantly: Levine et al. were learning dynamics models ($p(s_{t+1}|s_t, a_t)$) separately and relatively crudely. Our work on learned world models is fundamentally about doing this better. But I wonder if they could have pushed further with better forward models earlier.

> "The robot learns to see, and seeing is learning to act."

I'm not sure who said that (maybe I made it up), but it captures what I take from this paper.

One practical thing: they assumed good segmentation and reset between trials. That's fine for lab work, but it's a brittle assumption. Our experiments with the soft gripper have forced us to think about partial observability, dynamics at contact, things that go beyond the image classification mindset.

If I were starting over, I would use GPS as a component within a larger learning pipeline, not as the whole pipeline. Pretraining on video, combining learned models with planning, explicit reasoning about contact, all things this paper hinted at but didn't fully explore. #paper/to-reread

, ,  

Last read: Autumn 2022. Worth revisiting when working through world model designs for contact-rich tasks.
