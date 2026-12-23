---
tags:
  - research/world-models
  - idea
status: draft
project: World models
---

# Learned simulators vs world models

## The distinction

The core question: are we building a learned simulator or a world model for planning?

They sound like the same thing but they're not quite. A simulator predicts what happens next - given state and action, output the next state. It's evaluated on prediction accuracy. A world model, as I understand it, is an internal model of the environment that you can plan *with*. See [[世界模型是什么]] for what I mean by that. The difference is in the purpose and therefore in how you evaluate it.

Learned simulator: you train it to minimize prediction loss (L2, perceptual loss, whatever). You validate it on held-out test trajectories. Success means the model predicts accurately over N steps into the future.

World model for planning: you train it to be useful for planning. You care whether an MPC or diffusion planner can use it to reach goals in the real world. Success means the plan works.

These can overlap - a good predictor is usually useful for planning. But they're not identical. You could have a model that predicts well on average but has systematic biases that kill planning. Or a model that's imperfect but has learned the right invariances for your task.

## Argument for simulator framing

The simulator framing is more defensible scientifically. It's concrete. You measure prediction error. You can compare to other predictive models. You don't have to commit to a specific planner or reward function.

This matters because when people say "world model for planning" they often mean different things. Some mean latent models that work with specific planning algorithms. Some mean models that learn action-conditional dynamics. Some mean models that learn affordances or contact prediction. It's fuzzy.

If we frame this as "learned simulator for soft gripper manipulation," we can say: here's the model, here's the prediction accuracy on real data, here's how it compares to baselines. Cleaner. More publishable as a methods paper.

Also, the simulator framing lets us sidestep some hard questions. We don't have to solve the planning problem perfectly. We just train the best predictive model we can.

> [!warning]
> The risk is that reviewers will ask: but does it actually plan? And if we haven't tested that, we look incomplete.

## Argument for planning framing

But I think planning framing is actually where our work lives.

We're not just building a predictor. We're building something specific to manipulation. The contact dynamics matter. The gripper configuration matters. The task structure matters. All of that is about what you can actually do with the model.

When Wei and I worked on the contact-aware auxiliary loss, we weren't trying to predict better in a general sense. We were trying to learn representations that would help an MPC controller solve real gripper tasks. That's a planning objective, even if we didn't implement the full planner in those experiments.

> The framing shapes what experiments you do and what you measure.

If we frame it as world model for planning, we're forced to close the loop. We have to show that planning actually works. That's harder, but it's honest about what the work is for. And [[Paper 2 outline]] is already structured that way - latent world model, contact-aware loss, evaluated by planning success on real gripper. That's the natural next step anyway.

The planning framing also positions us better in the literature. There's a lot of work on video prediction. There's a lot of work on learned simulators for physics sim. But there's less on learned world models that actually close the loop on real robotic tasks. That's a stronger contribution.

Also, for [[Reviewer 2 anticipated#Experiments to add]], the question will come up: does this actually help you manipulate things? If we've framed it as planning, that question is built in. If we've framed it as simulation, it feels like we're dodging.

## What reviewers will think

Simulator framing: "This is technically sound but incremental. Lots of papers do learned dynamics models. What's novel here?" They'll ask why we didn't compare to TD-MPC2 or other baselines. They'll want to see ablations on every component. It feels defensive.

Planning framing: "You're claiming this is a world model for planning but you haven't shown full planning results yet." Fair criticism. But then the path is clear - you do the planning experiments, show it works, and that's the paper. It's a harder bar but it's the right bar.

Also, the planning frame lets us talk about the gripper and contact as *features* not bugs. "Our world model learns contact dynamics because the task requires it." That's more interesting than "our model predicts contacts too."

## Decision for now

I'm leaning toward planning framing for this next phase of work.

For Paper 1, we're already out - that's a learned simulator paper, prediction-focused, already submitted. Fine.

For Paper 2, I want to commit to the planning framing. Build the full pipeline: learn latent model with contact loss, use it with MPC on real gripper, measure success by task completion. That's harder but cleaner. That's what we're actually doing anyway.

It means we need to be more rigorous about the planning experiments. Can't half-measure it. But I think it's worth it.

![[Attachments/loss-curve.png]]

Call Mum on Sunday and ask if she's still doing the gongfu tea setup properly - I've been lazy with it lately.
