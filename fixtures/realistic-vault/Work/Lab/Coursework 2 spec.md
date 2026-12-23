---
id: s087hasktw
tags:
  - work/teaching
---

# Coursework 2 spec

## Task

Students implement a learned dynamics model for a simulated robot arm and test it on a simple manipulation task. The goal is to understand how neural network-based world models can be trained on interaction data and used for planning or control.

The task breaks into three parts:

1. **Data collection**: Use provided simulation (PyBullet) to collect trajectories of a 3-DOF arm reaching and pushing objects. Students write a data collection script that records states, actions, and next states. ~500 trajectories, 50 timesteps each.

2. **Model training**: Implement a simple feedforward dynamics model: state + action → next state. Architecture is flexible (students can experiment) but we suggest a 2-3 layer MLP with ReLU. Train on 80% of collected data, validate on 20%. Minimize MSE loss. Students must plot training and validation curves and comment on overfitting.

3. **Evaluation and short report**: Test the learned model by rolling it out in open-loop from random initial states and comparing predicted trajectories to ground truth. Compute average prediction error over a 10-step horizon. Write a short report (max 1500 words) discussing: what the model learned, failure modes, how error accumulates, and one simple extension they attempted (e.g. adding action history as input, or training a separate model per DOF).

Deadline: **Week 8**, aligned with [[Robotics course plan 2025]]. This gives 2 weeks after the lecture on learned models.

## Deliverables

- **Python code** (one `.py` file or a short notebook): data collection, model training, evaluation. Code should run end-to-end in under 5 minutes on a laptop.
- **Trained model checkpoint** (PyTorch `.pth` file or similar).
- **Plots** (PDF or PNG): training curves, example rollouts (3-4 trajectories showing predicted vs actual).
- **Report** (PDF, max 1500 words): see Task section for content. Short and to the point; no formal structure required, but must include the elements listed.

Submit all via the course portal as a single .zip file.

## Starter code

We provide a PyBullet environment with the arm and a simple object-pushing task. Starter code includes:

- `env.py`: wrapper around PyBullet, methods for reset, step, render.
- `data_collector.py`: skeleton for collecting trajectories; students fill in the loop.
- `model.py`: skeleton for the dynamics model class; students implement `__init__`, `forward`, and a training loop.
- `evaluate.py`: skeleton for rollout evaluation.

We deliberately leave key parts blank (e.g. the MLP architecture, the optimizer setup, the loss function computation) so students must make decisions. This is intentional: we want them to think about hyperparameters.

One design choice: we do NOT provide a pre-trained model. Students train from scratch. This is slower but more instructive. If a student's training is very slow or breaks, they can request help in lab sessions.

We do provide a reference solution (hidden) to check for grading consistency.

## Marking

Total: 100 marks. See [[Marking rubric]] for the framework, but adapted here:

| Component | Weight | Notes |
|-----------|--------|-------|
| Code correctness & runs | 40 | Does it collect data? Train without crashing? Produce sensible loss curves? |
| Report clarity | 25 | Are findings clearly explained? Is the discussion of failure modes thoughtful? |
| Code quality | 20 | Is it readable, commented, reasonably efficient? Are hyperparameters justified? |
| Extension or insight | 15 | Did they try something beyond the spec (e.g. recurrent model, data augmentation, multi-task)? Or show unusual depth of analysis? |

Late submissions lose 5 marks per day. No submissions accepted after 1 week late.

## Questions to anticipate

**Q: Do we have to use the starter code?**
A: No, you can write from scratch if you prefer. But starter code saves time and we've tested it. You're welcome to modify it heavily.

**Q: Can I use a different NN framework (TensorFlow, JAX)?**
A: Yes, fine. Just make sure your code and model checkpoint are reproducible and documented.

**Q: What if my model's training loss is still high after many epochs?**
A: That's okay to report and discuss. Common causes: data is too noisy, learning rate is wrong, network is too small, or the task is genuinely hard. Discuss this in your report. Marks are not deducted for high loss if your analysis is honest.

**Q: Can I collect more than 500 trajectories?**
A: Yes, more data often helps. But diminishing returns kick in fast, and you'll spend time collecting instead of analysing. 500 is enough to get a reasonable model and see interesting failure modes.

**Q: Do I have to use MSE loss?**
A: MSE is standard and recommended. If you use something else (e.g. Huber loss for robustness), justify it in the report.

**Q: Can my team do this in pairs?**
A: Check with your TA or course coordinator. Coursework 2 is individual, but we may allow pairs with clear role division noted in a README. Submit a request by end of week 6.
