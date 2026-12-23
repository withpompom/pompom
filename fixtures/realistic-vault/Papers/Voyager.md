---
id: 60zqrh5knk
authors: Wang et al.
year: 2023
venue: arXiv
read: 2024-01-15
---

# Voyager

Read the Voyager paper (Wang et al.) last week. Minecraft agent that bootstraps itself by writing and executing code skills, storing them in a library, then using those primitives to solve harder tasks. The curriculum emerges automatically: agent tries tasks, fails, writes new skills, repeats. Worth thinking about for soft gripper work. #paper #research/robot-learning

## Components

Standard loop: LLM (Claude?) gets current state, available skills from library, task description. Writes Python code that chains skills together and calls environment APIs. Executes it. If it fails, error message goes back to LLM with context ("you tried X, it didn't work because Y"). Prompt encourages the agent to abstract failures into new reusable skills rather than patching the same code repeatedly.

What's different from [[Code as Policies]]: they're actually using the library feedback loop. Code breaks, the agent reads the error, writes a new primitive. Keeps evolving. Less of the "LLM writes monolithic policy" problem.

The Minecraft domain is perfect for this because: grounded visual observation, discrete actions that compose cleanly, vast action space but skills are truly reusable (craft -> smelt -> store pattern appears everywhere). Makes you wonder how much this relies on that structure.

## Skill library

Skills stored as Python functions with docstrings. Agent can call its own library. Each skill is roughly tool-like: "mine wood", "craft workbench", etc. Not learned policies, just executable code, but abstracted. The library grows monotonically; old skills stay useful.

This is where it's clever. The library becomes common sense condensed into code. New tasks can leverage weeks of prior exploration without re-learning primitives.

## Could grasp primitives work like this

Tempted to try similar for soft gripper grasping. Store grasp skills as Python: "close gripper to target force", "spiral descent", "compliance mode with threshold", etc. Supervisor (human or learned model) chains them for new objects.

Problem: [[VPT]] and video prediction work because Minecraft is visual + discrete. Grasping needs continuous control, force feedback, real-time adjustment. A grasp skill that fails needs to recover mid-execution, not just report error and restart. Also, how do you make the library? Write primitives by hand? That kills the automation.

Maybe hybrid: learn force-aware controllers offline, then use Voyager-style assembly. But then you're not really bootstrapping from scratch.

Worth prototyping with simulation first.
