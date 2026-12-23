---
id: yk9r516r0w
tags:
  - project/gripper
  - hardware
status: in progress
---

## Assumptions

Started from the idea that we can model each finger as a constant-curvature beam. The finger is a silicone cylinder with an internal channel for pneumatic pressure, and when pressurised, it bends. This is not new, Festo and others have done this, but I wanted a simple enough model to feed into the world model learning.

Key assumptions:
- The finger cross-section stays roughly circular as it bends (Poisson's effect is small enough).
- Curvature is uniform along the length (constant $\kappa$).
- The silicone behaves as a linear elastic material over the working pressure range (roughly 0.2 to 0.6 bar).
- Wall stiffness dominates; we can ignore the internal fluid pressure gradient except as the loading.
- The bend is in 2D (no torsion).

The last one is dodgy because the finger can twist, but for now we're only trying to predict the 2D deflection that determines contact.

## Derivation

If the finger is a tube of inner radius $r_i$, outer radius $r_o$, and the material has Young's modulus $E$, then applying internal pressure $P$ causes a hoop stress in the wall. But the bending moment comes from the pressure acting on the curved surface inside.

For a beam bent to radius of curvature $R$, the curvature is $\kappa = 1/R$. The bending moment required is

$$M = E I \kappa$$

where $I$ is the second moment of area. For a hollow circular cross-section,

$$I = \frac{\pi}{64}(r_o^4 - r_i^4)$$

The internal pressure applies a distributed load along the inner surface. If we model the finger as a cantilever with uniform load from pressure, the moment at the base is

$$M = \frac{P \cdot r_i \cdot L^2}{2}$$

where $L$ is the finger length. Equating:

$$E I \kappa = \frac{P \cdot r_i \cdot L^2}{2}$$

$$\kappa = \frac{P \cdot r_i \cdot L^2}{2 E I}$$

The bend angle at the tip is approximately $\theta \approx \kappa L$ (for small angles).

$$\theta = \frac{P \cdot r_i \cdot L^3}{2 E I}$$

In practice, the silicone is not uniform, the wall thickness varies slightly due to the moulding process. We've made test fingers with different durometers using [[硅胶硬度]], which affects $E$ significantly. The model should include a stiffness correction factor $\alpha$ to account for both actual geometry and material nonlinearity.

$$\theta = \alpha \frac{P \cdot r_i \cdot L^3}{2 I}$$

where $\alpha$ absorbs the effective modulus.

## Fitting to data

![[finger-mould.png]]

We have pressure-angle data from five test fingers (Shore A durometer 20, 30, and two at A40, plus one OO30). Each was pressurised in steps from 0 to 0.8 bar with a fibre-optic bend sensor (FBG), and we recorded the output every 50 mPa.

| Finger ID | Durometer | Length (mm) | $r_i$ (mm) | $r_o$ (mm) | $\alpha$ fitted |
|-----------|-----------|-------------|-----------|-----------|-----------------|
| F1        | A20       | 85          | 4.2       | 7.8       | 1.24            |
| F2        | A30       | 85          | 4.2       | 7.8       | 0.98            |
| F3        | A40       | 85          | 4.2       | 7.8       | 0.76            |
| F4        | OO30      | 85          | 4.0       | 7.5       | 1.52            |
| F5        | A40       | 80          | 4.2       | 7.8       | 0.68            |

The fit is good up to about 0.5 bar for the A-durometer fingers. The OO30 is softer (lower modulus), so $\alpha$ is higher. We could use durometer as a proxy for $E$, but the relationship is nonlinear and manufacturer data is vague, so we just fit $\alpha$ directly from the linear regime.

## Where it breaks

Above 0.5 bar, the relationship deviates from linear. This is partly because the material becomes stiffer as strain increases (strain stiffening), and partly because large deflections mean the constant-curvature assumption fails, the bend is not uniform, it's concentrated near the base.

Also, the channel (we machine a 2 mm groove down the inside) is not perfectly sealed, so there's slight pressure loss over seconds during a hold. The FBG sensor can drift too, especially if the finger rotates slightly.

Tom ran a test where we tried to hold a fixed angle and measure pressure creep: within 10 seconds the pressure drops maybe 3-4% due to slow leakage and what looks like viscoelastic relaxation in the silicone. This matters for the control loop [[Control loop]] because we need to account for drift in the pressure-to-angle relationship over time.

The biggest problem: when the finger contacts an object, the contact force couples back into the bend angle. If we push against a wall, the reaction force at the contact point changes the moment distribution, so our constant-curvature model is now completely wrong. We can measure the actual angle via the bend sensor, but we can't predict it from pressure alone without knowing the contact force.

## Use in the world model

For [[World model 接口]], the action is the target pressure per finger. The world model needs to predict the resulting pose given the pressure command and (from the previous step) the observed contact state.

Our plan: use the constant-curvature model as a prior in the world model learning, but let the network learn a correction that accounts for material nonlinearity and light contact. The model gives us a fast, differentiable forward prediction; the learned part (via residual) can be small. This is better than trying to learn the full mapping from scratch because the constant-curvature model is already correct in the no-contact case.

We'll also need to measure bend angle in the real gripper, either with FBG sensors (expensive, fragile) or by vision. Vision is slower but more robust. Both will feed into the world model's observation.
