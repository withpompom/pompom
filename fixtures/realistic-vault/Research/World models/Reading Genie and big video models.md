---
status: done
---

# Reading Genie and big video models

## Summary of the papers

Genie (DeepMind, 2024) trains a diffusion-based world model on unlabeled internet video. The architecture is: a video tokenizer that compresses frames to discrete tokens, an autoregressive transformer that predicts latent actions from visual observations, and a diffusion model that generates future frames conditioned on those actions. They train on 70 billion frames of internet video without any action labels, the model learns to infer what actions must have caused the observed transitions, then uses those latent actions to condition frame prediction. It's quite clever in that way.

The claim is that this works for real-world video at scale. They show rollout videos that look coherent for ~10 seconds. On downstream tasks (they test on some manipulation datasets), the learned latent space transfers reasonably well, better than some baselines but not dramatically. The whole thing requires massive compute, they don't publish exact numbers but clearly talking about months of A100 time.

The related papers are the obvious ones: Dreamer (Hafner et al.) for learning world models in latent space, Sora for diffusion-based video generation, and then a bunch of work on action-conditioned video models. The key difference from Dreamer is that Genie uses diffusion instead of autoregressive frame generation, and learns actions from data rather than assuming they're given.

## What is actually new

> The autoregressive latent action inference is the core novelty. Instead of assuming actions are given or learning a separate action recognizer, they just make the action tokens part of the autoregressive sequence and let the model learn to predict them as intermediate variables.

This is different from prior work in a useful way. Most world models assume action labels exist. Genie says: if we have video of the world changing, the model can figure out what actions caused those changes by treating them as latent variables in the generative process. Elegant, and it sidesteps the expensive problem of labeling actions in internet video.

The diffusion decoder is less novel, that's become standard for high-quality image generation, but the combination is new. And the scale matters. They can absorb so much data that the model sees many variations of the same object, scene, and action, which gives it robustness internet models usually don't have.

![[Attachments/loss-curve.png]]

The transfer results are... honest, I think. Not breakthrough, but real. On some downstream tasks the representations help. On others they don't. And of course on tasks that require precise control (their own gripper experiments) the results are mixed. That's the bit that matters most for us.

## Relevance to us

Probably limited, being honest. We don't have 70 billion frames or the compute to train on them. We have two A100s on a good month and maybe 20 transformer runs before we need to hand the queue back to others, see [[Compute budget]]. Genie's approach requires scale to work. The latent action idea might transfer, but their specific architecture, training procedure, the hyperparameters they use, all of it assumes you're drowning in data and can burn compute.

That said. The paper argues something important: you can learn dynamics models from unlabeled video. Our lab's soft gripper project could in principle benefit from that, we have some unlabeled robot video from previous experiments. But we would need to: (1) reimplement this (their code is not released), (2) tune it for small data instead of internet scale, (3) figure out what "latent action" means when our actual actions are gripper pressure and joint angles. Point (3) is non-trivial.

Also, does realistic video generation actually mean the model understands manipulation dynamics? I'm skeptical. See [[Is Sora a world model]], my notes on that question.

## Questions for reading group

I'm presenting this on [[周五 reading group]] and I'm most worried about explaining the latent action part clearly. Here's what I want to ask the group:

- Does the latent action space actually decompose into meaningful control dimensions, or is it just a black box that happens to compress the information? They show some t-SNE plots but it's hard to tell.
- The model sees internet video of humans, robots, and other agents all mixed together. How does it know what actions correspond to what agent? Or does it not, and that's why transfer is weak?
- Real manipulation often requires precise timing and force control. Diffusion models are sample-efficient but not deterministic. For control, that might be a problem. Has anyone tried this on actual robot tasks?
- If we were to build a version for our gripper, what would we change first?

See also [[Latent dynamics reading list]], I should re-read Dreamer v3 before the group meeting.

> [!warning]
> The paper doesn't discuss failure modes much. How often does the model hallucinate physically impossible transitions? They show successes but not many failures. That's a red flag for me.

## Quotes to remember

From the abstract: "We demonstrate that modeling video data generatively from the internet teaches representations of actions, objects, and physics that are useful downstream."

And from the experiments section, which I found honest: "While representations learned from large-scale internet video transfer better than random features, transfer remains limited by the domain gap between internet video and downstream task domains."

Also their conclusion: "The learned latent action space is interpretable for some phenomena (object permanence, forward motion) but not for others (contact dynamics, deformation)."

That last one stuck with me. It's the crux. Latent action spaces can capture some physics, not all. For our work on soft grippers, where deformation and contact are the entire point, that's a real limitation.

---

#research/world-models #research

Need to follow up on [[Genie follow-up papers]] soon. There's probably already a wave of papers trying to scale this down or apply it to robotics. And I should check if they released any code or weights, even if unofficial.
