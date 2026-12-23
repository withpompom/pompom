---
id: w0g479x7qm
authors: LeCun
year: 2022
venue: OpenReview
read: 2024-08-05
---

# LeCun path paper

Read through LeCun's position paper on JEPA, configurable world models and cost modules for RL. Assigned by Okafor for reading group. Very conceptual, lots of diagrams, zero experiments. The framing is genuinely interesting but I kept waiting for actual results and found... nothing. #paper #research/world-models

## Architecture sketch

The core idea: learn a world model that predicts in some latent representation space, not pixels. Prediction happens via a configurable module (the 'predictor') that takes current state, action, and produces next state. Separately, a 'cost module' learns to map states to rewards/losses. The agent then does planning in this latent space.

He's explicit that this avoids the pixel-level blur problem that's killed most world model approaches. See [[World Models]] and [[DreamerV3]] - both tried to generate pixels and it's just... soft. Instead, JEPA-style prediction works on [[I-JEPA]] representations, which is what LeCun's been pushing. The encoder-predictor-decoder setup, where you learn to predict the *representation* of the next frame given the representation of the current one, masked input, etc.

The 'configurable' bit means you can swap in different dynamics models (MLP, transformer, what have you) without retraining the whole stack. Cost module is separate too. In principle modular, reusable. Sounds good on paper.

> If we want agents that can actually plan over long horizons and reason about different action sequences, we cannot afford the computational cost of pixel-space simulation.

That's roughly his argument. Fair enough.

## Where I agree

- Pixel space is genuinely the wrong place to do prediction for control. Even VAEs blur everything out. This is old news but he's right.
- Latent space prediction is more tractable. [[I-JEPA]] showed this works for vision. Prediction of masked blocks is elegant.
- Having a separate cost/reward module makes sense - you can potentially train it from less data, or transfer it.
- The framing of "world model as tool for planning, not generation" is refreshing compared to the dream-training narratives.

- [ ] Look up whether anyone's actually combining JEPA-style prediction with RL planning (not just vision SSL)

His complaint about end-to-end RL needing huge amounts of interaction is valid. A good world model should reduce that. We see it in the lab too - Tom's policy learning took forever before we had decent imagined rollouts.

## Where I roll my eyes

No experiments. None. Not one. This is a position paper, fine, but there's nothing grounding the claims. Does this actually work better than end-to-end RL? Faster? More sample-efficient? We don't know because he doesn't show us.

The modularity claim feels overstated. Yes, swapping predictors is clean architecturally. But does the cost module learn well if you change the world model encoder? Does transfer actually work? These are empirical questions he doesn't touch.

> [!warning]
> "Configurable world models" is a nice phrase but could just mean "an encoder, a dynamics model, and a decoder." That's not new. The contribution here is... what exactly?

For manipulation specifically (which is our problem), there's a huge handwave. Contact dynamics are hard. Friction, compliance, deformation. Pixels are indeed bad for prediction, but so is latent space if your encoder hasn't learned to capture contact. He doesn't discuss this. [[DreamerV3]] does work in Minecraft where the physics is simple.

The cost module learning from which signal? He says "rewards" but real robot tasks don't come with dense rewards. Do you learn the cost module from sparse feedback? From human demos? He doesn't say.

- [x] Check if the paper has appendices I missed
- [ ] Ask Okafor whether there's follow-up work from his lab

The paper reads like a very smart person thinking aloud at a whiteboard. Which is fine for a position paper, but I want to see whether the ideas actually stick when you implement them.

## Reading group prep

Planning to present [[2026-04-22 Reading group JEPA]] angles on this, especially the latent-space prediction framing. Wei's already going to talk about [[I-JEPA]] itself so I'll focus on the RL/world model side.

Key points to raise:
- The pixel-blur problem is real and he's right about it. We've felt it.
- But this still doesn't tell us how to handle contact-rich tasks. The robot gripper has maybe 50 DOF and deformable pads. Encoding that into a learned latent space is itself a huge problem.
- [[JEPA vs reconstruction]]: can you do control with pure latent prediction, or do you still need some pixel decoder for imitation/BC? That's worth debating.

Sam asked me yesterday what I'm working on and I tried to explain this paper. Got halfway through and realised I couldn't answer "but does it actually work?" which is embarrassing. Need to find actual experiments before Tuesday. #paper/to-reread

Separately: this connects to our soft gripper work. If we're going to learn dynamics on tactile + vision, should we even bother with a pixel decoder? Maybe the representation itself is the useful thing. Add to [[2026-09-15]] thinking list.
