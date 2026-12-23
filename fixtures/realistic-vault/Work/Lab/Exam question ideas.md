---
tags:
  - work/teaching
---

# Exam question ideas

## Section A short questions

- [ ] Write Q1 and Q2 properly

Q1 (4 marks): A 2-link planar arm has Jacobian $J(\theta)$. Explain what happens to the arm's ability to move in all directions when $\det(J) = 0$. Why does this matter for control?

Q2 (5 marks): The controllability matrix for a linear system is $\mathcal{C} = [B \, AB \, A^2B]$. What does it mean if $\text{rank}(\mathcal{C}) < n$? Give one example of a system that is not controllable.

Q3 (6 marks): You have a learned world model $\hat{s}_{t+1} = f_\theta(s_t, a_t)$ trained on robot data. Why is planning with this model hard when the model is imperfect? Name two ways to make planning more robust.

- [x] Check with Dr Okafor before finalising

## Section B long questions

Q4 (15 marks): Consider a 3-link arm with end-effector position $\mathbf{p}(q) \in \mathbb{R}^2$ and orientation $\phi(q)$. The Jacobian is:

$$J(q) = \begin{bmatrix} \frac{\partial \mathbf{p}}{\partial q} \\ \frac{\partial \phi}{\partial q} \end{bmatrix} \in \mathbb{R}^{3 \times 3}$$

(a) (5 marks) What is the geometric meaning of the null space of $J$? How would you use it to move the end-effector while keeping position fixed?

(b) (7 marks) Explain how you would detect a singularity numerically and what happens to inverse kinematics near a singularity. Reference the [[Week 4 lecture kinematics|week 4 lecture kinematics]].

(c) (3 marks) For the soft gripper project, we care about position but not orientation. How does this change your approach to the Jacobian?

Q5 (18 marks): Model-based planning for manipulation.

A gripper must pick an object from position $s_0$ and place it at $s_g$. You have:
- A learned forward model: $s' = f(s, a) + \epsilon$, where $\epsilon$ is model error
- A cost function $c(s, a) = ||a||^2$ (action cost)

(a) (6 marks) Write out the planning objective for a horizon $T$. Should you minimize expected cost or worst-case cost? Justify.

(b) (8 marks) The model error $\epsilon$ grows with planning horizon. Describe a method to plan robustly despite this (e.g., model predictive control, trajectory optimization with uncertainty, or another approach). What are its computational costs?

(c) (4 marks) In practice, why do we rarely plan perfectly to $s_g$, and what do we do instead?

## Too hard

Q6 (20 marks, but probably bin this): Derive the condition under which a nonlinear system $\dot{x} = f(x, u)$ is locally controllable around a point $(x^*, u^*)$ in terms of the Lie bracket $[f_u, f]$ of the drift and control vector fields. Apply this to a 2D mobile robot with unicycle dynamics. (Too specialist for a first robotics exam; maybe save for final year.)

## Model answers to write

- [ ] Q1: singularity = det(J) = 0, Jacobian loses rank, some directions unreachable, inverse kinematics blows up
- [ ] Q2: rank deficiency means not all states reachable from origin; e.g. cart-pole if you can only push horizontally ... actually think of better example
- [ ] Q3: (i) drifting predictions, (ii) distribution shift, (iii) remedy: replan often, use ensemble, learn uncertainty bounds, constrain to reliable region
- [ ] Q4(a): null space is self-motions, redundancy; use IK with null space projection
- [ ] Q4(c): only 2 DOF needed now (not 3), so Jacobian is $2 \times 3$, always underdetermined, lots of null space
- [ ] Q5: this one's open-ended, accept good reasoning on robustness
- [x] Check Sam's kitchen for 龙井 tea before Sunday call to parents; they always ask
