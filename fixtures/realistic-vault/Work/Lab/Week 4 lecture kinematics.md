---
tags:
  - work/teaching
---

## Aims

Get students to the point where they can compute forward kinematics for a serial arm, understand the Jacobian as a local linearization, recognize singularities, and work backwards from task space to joint space (inverse kinematics, at least conceptually). This is foundational for everything else on [[Robotics course plan 2025]]. Last year's cohort struggled with the chain rule in the Jacobian derivation and got very confused about what singularities mean physically. Need to hit those harder this time.

## Forward kinematics

Start with the 2-link planar arm because it's simple enough to draw on the board without losing people, but rich enough to show the structure.

Link 1 length $l_1$, link 2 length $l_2$, joint angles $\theta_1$ and $\theta_2$. End effector position is
$$x = l_1 \cos\theta_1 + l_2 \cos(\theta_1 + \theta_2)$$
$$y = l_1 \sin\theta_1 + l_2 \sin(\theta_1 + \theta_2)$$

This is just cascaded coordinate transforms. Make sure they see that $\theta_2$ is relative to link 1, not absolute. The DH convention gets introduced here but I'll keep it minimal for now - full treatment is week 2. Do one worked example: set $l_1 = l_2 = 1$, compute end effector position for $[\theta_1, \theta_2] = [\pi/4, \pi/4]$. They should get $[(\sqrt{2}+1)/2, (\sqrt{2}+1)/2]$ or close to it.

Then the 3-link arm. Same idea but now the math gets messy if you try to write it all out. The point is that forward kinematics is always tractable: you just apply rotations and translations sequentially. It's always well-defined. Singular configurations exist but they don't break the computation.

## Jacobian and singularities

The Jacobian relates velocities in joint space to velocities in task space:
$$\dot{\mathbf{x}} = J(\boldsymbol{\theta}) \dot{\boldsymbol{\theta}}$$

where $J_{ij} = \frac{\partial x_i}{\partial \theta_j}$. For the 2-link arm:
$$J = \begin{bmatrix} -l_1\sin\theta_1 - l_2\sin(\theta_1+\theta_2) & -l_2\sin(\theta_1+\theta_2) \\ l_1\cos\theta_1 + l_2\cos(\theta_1+\theta_2) & l_2\cos(\theta_1+\theta_2) \end{bmatrix}$$

The Jacobian is local - it changes as the arm moves. This is crucial. Students often think of it as a fixed matrix.

A singularity occurs when $\det(J) = 0$, which for the 2-link arm is when link 2 is either fully extended or fully folded back (i.e., $\theta_2 = 0$ or $\theta_2 = \pi$). At these configurations the arm can't move the end effector in all directions - there's a lost degree of freedom. You lose the ability to invert the Jacobian to compute inverse kinematics. This will come up again in [[Exam question ideas]].

## Worked example

Take the 2-link arm with $l_1 = 1, l_2 = 1$. Configuration $[\theta_1, \theta_2] = [\pi/4, \pi/2]$.

End effector is at $x = \cos(\pi/4) + \cos(3\pi/4) = \frac{\sqrt{2}}{2} - \frac{\sqrt{2}}{2} = 0$ and $y = \sin(\pi/4) + \sin(3\pi/4) = \frac{\sqrt{2}}{2} + \frac{\sqrt{2}}{2} = \sqrt{2}$.

Compute the Jacobian:
$$J = \begin{bmatrix} -\frac{\sqrt{2}}{2} - (-\frac{\sqrt{2}}{2}) & -(-\frac{\sqrt{2}}{2}) \\ \frac{\sqrt{2}}{2} + (-\frac{\sqrt{2}}{2}) & -\frac{\sqrt{2}}{2} \end{bmatrix} = \begin{bmatrix} 0 & \frac{\sqrt{2}}{2} \\ 0 & -\frac{\sqrt{2}}{2} \end{bmatrix}$$

So $\det(J) = 0$. This is a singularity! The arm is fully extended along the y-axis and can only move the end effector vertically, not horizontally. Good test of understanding.

## Things students got wrong

Last year roughly half the class got confused about whether the Jacobian was time-varying or constant. Some wrote it as if it were a property of the arm itself rather than a description of the local kinematics at a particular configuration. Emphasize: the Jacobian depends on $\boldsymbol{\theta}$, so as the arm moves, $J$ changes.

Second big mistake: they computed the Jacobian columns correctly but then thought singularities only happened at the edges of the workspace. Actually singularities can occur anywhere depending on the arm design. For a 3-link arm in certain configs you get singularities in the middle of the reachable space. This matters for motion planning.

Third: treating inverse kinematics as simple matrix inversion. It's not. You can only invert locally (using $\dot{\boldsymbol{\theta}} = J^{-1} \dot{\mathbf{x}}$), and you can't invert at all at a singularity. For offline planning you need numerical methods or analytical solutions when they exist. Don't promise a silver bullet here.
