---
id: ey5ev3s4f8
tags:
  - paper
  - research/robot-learning
authors: Brown et al.
year: 2020
venue: NeurIPS
read: 2024-09-21
---

## What they did

Brown et al. scaled up a transformer LM to 175B parameters on 300B tokens of text. The key finding: you can prompt the model with a few examples of a task (in-context learning) and it performs reasonably well on new instances without any parameter updates. Few-shot prompting beats zero-shot, and more examples help up to a point.

The mechanism seems to be that the model implicitly learns to "recognize" task structure from the prompt examples and adjust its output distribution accordingly. It's not learning in the traditional sense. It's pattern completion at test time.

| Model size | Few-shot capability |
|---|---|
| Small (125M) | Poor |
| Medium (1.3B) | Weak |
| Large (175B) | Strong |

The scaling is impressive. More parameters + more data = better in-context learning. See [[Scaling laws for neural LMs]] and [[Chinchilla]] for the broader picture on compute-optimal training.

## What I liked

The empirical breadth. They tested on code, arithmetic, QA, translation, dozens of tasks. The few-shot results are genuinely useful for many NLP problems. And the paper is honest about failure modes: arithmetic still breaks, reasoning is shaky.

The scale itself was a statement. Before GPT-3, the idea that throwing massive parameters and data at a simple objective could yield general-ish capabilities felt uncertain. This made it concrete.

## Doubts

The robotics problem is totally different. Few-shot learning in LLMs works because the training data is huge and diverse, and the test-time task is pattern completion in a learned representation space. Robots don't have that luxury. Even with [[RT-2]], which tokenizes actions as semantic strings, you're still working with maybe 10^4 to 10^5 trajectories. You can't do real few-shot learning with so little data.

Also: in-context learning in GPT-3 is probably shallow. It's pattern matching, not flexible reasoning. For robot tasks, you need actual compositional generalization. Prompting a gripper controller with three examples won't teach it a new skill the way prompting GPT-3 does.

## Link to my work

We've been thinking about learned world models that can adapt quickly. Few-shot prompting is seductive, but for our soft gripper work, I think we need either (a) massive pretraining on robot data (we don't have it), or (b) meta-learning / gradient-based adaptation on smaller datasets. In-context learning without the scale feels like wishful thinking.
