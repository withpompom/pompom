---
id: arbjv25r58
---

## Opening hook

I keep having to explain this to people - undergrads, collaborators, even myself at 3am before a paper deadline. "So your world model is like a video generator?" No, not really. Or not in the way you're imagining. And I think this matters because the confusion shapes what people expect from the model and what they try to build it for.

The core thing is this: a world model is a learned representation of how state changes. That's it. Everything else follows from there. But everyone immediately thinks of either a pixel-space video generator or a full physics simulator, and neither is quite right.

## Three things it is not

**It is not a video generator.** A video generator learns to produce plausible visual sequences. It's optimized for perceptual realism - what looks right to a human watching. But plausibility in pixels and accuracy in state dynamics are not the same thing. You can have a model that generates beautiful, coherent-looking video but completely fails to predict what actually happens to the gripper orientation at step 15. The loss functions are different. The learning targets are different.

**It is not a full physics simulator.** People sometimes assume that if you're learning dynamics, you're learning something like Mujoco or PhysX - a complete forward model of all the forces and constraints. But that's overkill for most control tasks, and honestly, learning it end-to-end is harder than useful. What we actually want is a prediction model that's good enough for the specific task at hand. For [[Imitation vs prediction]], this distinction matters enormously. The prediction model doesn't need to be a simulator; it needs to be predictive where it counts.

**It is not a memorizer.** This one I see less often but it's important. People sometimes ask: doesn't the model just overfit to the training data? Yes, if you train it wrong. But the goal is to learn generalizable structure in the dynamics, not to store a lookup table of trajectories. The inductive biases matter here - architecture, training procedure, regularization.

## The analogy I keep reusing

I've started using this one in papers and talks: a world model is like a musician learning to hear a piece of music they've never played before. 

When a musician hears a melody, they don't need a perfect acoustic simulation of the recording studio to understand what they're hearing. They don't even need to see a spectrogram. But they do need an internal model - learned through practice and listening - of how musical structure works, of how notes relate to each other, of what comes next based on what came before. That model lets them anticipate, transpose, improvise.

> A world model is a learned capacity to predict the next state given current state and action, using whatever representation is useful for that task.

The other analogy I like is simpler but maybe less precise: it's a dictionary, not an encyclopedia. When you learn what a word means, you don't memorize every use of it in history. You learn enough structure to predict how it's used in new contexts.

> [!note]
> Neither analogy is perfect. The problem with analogies is they always break somewhere. But they help when people ask "so is it like a video predictor" and I can say no, it's more like learning to hear structure than learning to film reality.

## What I am unsure about

I want to write this clearly without sounding like I'm being pedantic. There's a risk that this reads like "actually, you're all using the wrong word" which is exactly the kind of note that makes people's eyes glaze over. But I do think the confusion matters. It affects what we build and what we expect.

The other thing I'm unsure about is whether I should get more technical. Should I talk about latent spaces? The reason why do my rollouts get worse the further out you predict is partly about representation collapse and accumulating errors, and that's worth saying. But then this stops being a blog post for everyone and becomes a blog post for people already deep in the weeds.

Also: is two analogies enough? Too many? Priya's advice was to pick one strong one and stick with it, but I genuinely think both of these capture something different.

## Ending

The reason this matters is practical. If you build a model thinking it should be a video generator, you'll optimize for the wrong thing and be disappointed. If you treat it like it must be a physics simulator, you'll demand too much and build something brittle. But if you understand it as a learned representation of dynamics, useful specifically for prediction and control on your task, then you can ask better questions about what you actually need.

See also: [[Why do my rollouts drift|why do my rollouts]]

#writing #writing/blog
