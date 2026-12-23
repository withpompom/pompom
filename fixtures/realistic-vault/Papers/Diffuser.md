---
id: xb4smfnv2k
tags:
  - paper
  - research/robot-learning
authors: Janner et al.
year: 2022
venue: ICML
read: 2024-03-02
---

# Diffuser

## Core idea

Janner et al.'s Diffuser reframes trajectory optimisation as a denoising problem. Instead of planning step-by-step (the old way: sample actions, roll out, evaluate, repeat), you treat the whole trajectory as a high-dimensional vector and denoise it. Start with Gaussian noise over the entire plan, then iteratively refine it using a learned diffusion model that's been trained on good trajectories from offline RL data.

The appeal is obvious: you sidestep the compounding error problem. In world model-based planning, errors accumulate across timesteps because each predicted state feeds into the next prediction. Here, you're jointly optimising the entire sequence, conditioning on your current state and the task, and the diffusion process naturally handles the distribution over plausible trajectories.

They show it works reasonably well on locomotion and manipulation tasks. The model learns a prior over good trajectory shapes from data, and at test time you're doing inverse problem solving: find the trajectory that's both likely under the learned prior and achieves your goal. It's elegant in theory.

## How it differs from a world model + MPC

The standard approach I've been thinking about is [[PETS]] or [[TD-MPC]] style: learn a forward model (or latent model), then do MPC by repeatedly sampling and evaluating candidate trajectories against that model. You run a forward prediction loop, compute a cost, backprop or cross-entropy refine to get better actions.

Diffuser skips the explicit forward model. No step-by-step rollout. You train the diffusion model directly on state-action sequences and their outcomes from logged trajectories, so it implicitly learns what good plans look like without needing to predict individual state transitions.

> [!note]
> This is actually quite different from [[Diffusion Policy]], which also uses diffusion but operates in action space and uses visual observations to condition. Diffusion Policy is a reactive policy; Diffuser is a trajectory planning method.

The comparison point is: you could use a world model and MPC. Diffuser claims to avoid the cost of repeated forward simulation and the drift that accumulates. But there's a catch - you're not explicitly checking whether a trajectory is feasible given your current state. You're denoising in the space of trajectories you've seen before, which should help with plausibility, but it's less direct than "simulate this plan and see where it gets you."

[[TD-MPC]] tries to have it both ways - learning in a learned latent space - but Diffuser is claiming the diffusion prior itself is enough.

## Guidance and cost functions

At inference time, you need to guide the diffusion process toward trajectories that achieve your task. This is where classifier guidance or unconditional score matching comes in. You can either train a separate classifier on the task, or compute gradients through a learned cost function to nudge the denoising trajectory.

The math is roughly: at each denoising step $t$, you have a score estimate $\nabla_x \log p(x_t)$ from the diffusion model, and you want to add a guidance term $\lambda \nabla_x \log p(y | x_t)$ where $y$ is your goal. The result is that you're sampling from a posterior-like distribution over plans.

In practice they use learned inverse models (given a trajectory, predict the resulting state) or reward functions to define the cost. This is reasonable but does introduce another learned component that needs to work well.

## Speed problem

Here's where I'm skeptical: inference still requires dozens of diffusion steps to denoise from noise to a coherent trajectory. Each step requires a forward pass through the learned model. Compare this to [[PETS]], which does multiple forward simulations but each is very cheap with the MPC hardware or a small learned model.

Janner et al. claim it's fast enough for "planning-as-inference," but the wall-clock numbers I saw don't look dramatically better than good MPC on real hardware. Yes, you avoid the compounding error problem, but you've traded it for the cost of iterative refinement. On a robot doing real-time manipulation, this feels tight.

They do show it can scale to longer horizons without degradation, which is nice. But I'd want to see detailed timing comparisons against [[TD-MPC]] or a well-tuned [[PETS]] ensemble on the same tasks before being convinced this is the win it's being sold as.

## Could it work for soft gripper planning

For our soft gripper work, the appeal would be using the diffusion model to plan entire grasping trajectories - from observation to contact to closure - jointly, rather than step-by-step rollouts. Given that soft grippers have complex contact dynamics and our world model is still somewhat noisy (we're working with deformable objects), having a learned prior over feasible motions could help.

The challenge: we need closed-loop feedback. You can't really commit to a full trajectory with a soft gripper without sensing and correcting. A trajectory plan that goes wrong at step 5 can't recover by step 20. Diffuser as framed assumes you can execute the whole plan, or you replan. Replanning at 10 Hz means you need to denoise quickly.

Also, we'd need good logged trajectories to train the diffusion model. We have some successful grasps, but not as many diverse demonstrations as Janner et al. had for their tasks.

I think the core idea is sound - avoiding the step-by-step rollout bottleneck is valuable. But for manipulation with contact, receding horizon control (like the 8-step [[Diffusion Policy]] approach Tom wants to try) might be more practical than global trajectory diffusion.

See also: [[DDPM]]
