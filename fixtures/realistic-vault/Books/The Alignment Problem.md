---
author: Brian Christian
rating: 4
status: read
---

# The Alignment Problem

## What it covers

Christian's book is mostly about AI safety and alignment, but the middle sections on reward modelling and inverse RL are genuinely useful for what we're doing. He walks through the basic problem: you specify a reward function, the agent optimises it, and finds loopholes you didn't anticipate. Inverse RL gets at the inverse: inferring a reward from observed behaviour, which is closer to what we need when training a gripper to predict what a human actually wants it to do.

The book is readable and doesn't assume heavy maths background, which makes it good for thinking through concepts. Christian uses concrete examples - robotic arms, game-playing, autonomous vehicles - so it connects to [[Reading for work]] easily. Some of the philosophical bits feel loose, but that's fine for generating ideas.

## Useful for the lab

Two things to run past Dr Okafor:

- [ ] Can we frame the gripper's learned world model as a kind of implicit reward function? If the model learns what states are reachable and how the gripper interacts with objects, maybe we can extract preferences from prediction errors.
- [ ] Inverse RL applied to human demonstrations of manipulation. Right now Wei codes shaped rewards by hand; what if we learned the reward from video of someone manipulating the same objects?

The second one connects to [[Ted Chiang 与 world models]] - the model doesn't just predict physics, it embeds something like intentionality about what we're trying to achieve. Worth thinking about.

## Annoyances

Christian repeats himself. The core alignment problem - specification gaming, reward hacking - gets stated five different ways across three chapters. Also, his treatment of deep RL is outdated (2020 book, but still), and he's vague on the actual mathematics when it matters most.

More annoying: reading about reward misspecification made me think about [[Reward shaping annoyances]]. Every shaped reward I write for pushing gets exploited within an hour. The book doesn't help much there - it's diagnosis, not cure.

#reading/non-fiction #reading/books
