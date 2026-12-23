---
author: James Gleick
rating: 4
status: read
---

# The Information

## Shannon

Gleick's book sits well - the chapters on Shannon are the clear spine, and he makes the telegram-to-DNA arc less cheesy than it could be. Shannon's insight was that information isn't about meaning, it's about uncertainty. You measure it by how much you didn't know before. The technical part is spare: $H(X) = -\sum p(x) \log p(x)$, the formula itself elegant in how it captures redundancy and surprise.

What strikes me is how Shannon worked at Bell Labs on purely theoretical problems while telephone networks were everywhere around him. He wasn't trying to compress speech; he was asking what compression *is*. That distance between abstraction and infrastructure feels important now. We do similar work - learning models of the gripper's world without caring much what the gripper cares about.

> Information is the resolution of uncertainty.

Gleick threads in the historical details well enough: Wiener, McCulloch, the whole cybernetics moment. Less interested in his tangents (which are many), but the core argument sticks. #reading/non-fiction

## Entropy in one line

Entropy is the average number of bits needed to specify the state when you only know the probability distribution: higher entropy means more surprise, more bits needed, less compressibility.

## Thoughts for the lab

The connection to what we do is obvious but worth writing down. A learned world model that compresses well must have learned low-entropy representations of what matters. If the model can predict the gripper's next state in fewer bits, it's found structure. [[Ted Chiang 与 world models|ted Chiang 与 world]] keeps nagging at me - what does it mean for a model to "know" something if knowing is really just compression?

Priya's been talking about using information gain as an exploration bonus in RL. That's [[Mutual information]] - how much does observing action A reduce uncertainty about outcome B? It's elegant mathematically. I should work through whether that's doing what we think it's doing or if it's just another proxy metric.

Read this in parallel with [[GEB]] years back (didn't finish, again), and Gleick does the recursion and self-reference better. More digestible.
