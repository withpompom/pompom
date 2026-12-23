---
id: rv01es
tags: [essay, research/robotics]
aliases: [On learned simulators]
---

# On learned simulators, and why they keep surprising us

A world model is a simulator you learn instead of write. That one sentence carries most of the argument of this essay, and most of its trouble.[^1] The rest is about what follows when you take it seriously: what you gain, what you quietly give up, and why the second list is longer than people expect.

I started writing this after a week of watching a policy that looked brilliant in its own imagination and clumsy on the bench. The gap was not a bug in the usual sense. It was the model doing exactly what it was trained to do, on data that never showed it the thing that mattered.

## Where the idea comes from

The old way to plan is to write down the physics. You describe the arm, the table, the friction of the gripper pads, and a planner searches through futures in that description. It works when the description is good and fails, sometimes gently and sometimes not, when it is not.

The new way is to learn the description from experience. A network watches what happens after each action and learns to predict it. Then the planner searches inside the network instead.[^2]

### What a model has to get right

Three things, in rough order of how often they go wrong:

1. The **next observation**, or something that stands in for it.
2. The **reward**, if the task has one, which is often far easier to predict than the picture.
3. The **uncertainty**: where the model has seen enough to be trusted, and where it is guessing.

The third is the one that gets dropped first when a deadline comes near, and the one that decides whether the planner can be let loose.

#### A note on latent spaces

Most modern models do not predict pixels. They predict a compressed state and decode it only when someone wants to look. That saves a great deal of compute and hides a great deal of error, because a latent state can be wrong in ways that never show in the decoded picture.

##### An aside on decoders

A decoder that draws a plausible picture is not evidence that the state is right. It is evidence that the decoder is good at drawing plausible pictures.

###### The smallest heading this note has

Six levels of heading are more than any essay needs. This one is here so the smallest size can be seen next to body text, and so the contents panel has something deep to show.

## The second argument: compounding error

A one-step error of one per cent sounds harmless. Over fifty steps it is not. Each prediction feeds the next, so small mistakes stack, and the planner, which is an optimiser, goes looking for the places where the model is most wrong in its favour.[^optimiser]

> The planner is not your friend. It is a very fast, very literal colleague who will find every loophole in the model you gave it.

There are three common answers:

- Plan over short horizons and re-plan often.
- Penalise futures where an ensemble of models disagrees.
- Keep a real-world check in the loop, even a cheap one.
  - A force threshold on the gripper.
  - A camera check every few steps.
    - With its own small model, trained apart.

None of these is free, and each one moves the problem somewhere else rather than removing it.

### Measured, not argued

On our pick-and-place task, re-planning every eight steps cut the failure rate from 31% to 12%. Penalising disagreement cut it further, to 9%, at roughly twice the compute. The numbers are small and the task is narrow; the direction is what matters.

---

## What we give up

Writing the physics by hand made us understand it. Learning it lets us skip that, which is wonderful until something fails and nobody can say why. A learned model is a compressed record of the data it saw, with all the gaps and habits of that data.[^3]

### Things worth keeping from the old way

- Units, written down.
- A plain list of what the model was never shown.
- One hand-written sanity check, however crude.

## Closing

Learned simulators are worth the trouble. They are also a debt, and like most debts they are cheapest when you know you have taken one on.

[^1]: The phrasing is borrowed from a conversation at a workshop; I have not found who said it first.
[^2]: This hides a choice between planning at decision time and training a policy inside the model. Both are common, and both inherit the same errors.
[^optimiser]: A footnote with a longer body, to see how the list at the end wraps. Any optimiser pointed at an imperfect model will exploit it: that is what optimisers do, and it is why the uncertainty estimate is not a nicety but the thing that keeps the whole arrangement honest. See also the [[World models]] note.
[^3]: And with the habits of whoever chose what to record.
