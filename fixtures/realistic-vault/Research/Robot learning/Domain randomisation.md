---
id: wr3t3hnfc2
---

## Parameters

Randomizing: friction (μ static and kinetic), object mass, lighting (intensity, position, colour temp), camera pose (slight translations and rotations), gripper compliance. Not randomizing contact dynamics or the actual mesh geometry - that's asking for trouble.

The friction is crucial. Real grippers have inconsistent contact, and the sim assumes perfect coulomb. For the soft gripper especially, we need to account for the deformation affecting apparent friction. Mass affects the momentum during approach - too light and the policy learns to trust dynamics that won't hold on real objects.

Lighting matters more than expected. Our RGBD camera is sensitive to ambient IR, and specular highlights shift with angle. The policy was learning to use these as implicit state cues, which obviously doesn't transfer.

## Ranges I used

```python
friction_static = np.random.uniform(0.3, 1.2)
friction_kinetic = np.random.uniform(0.2, friction_static * 0.9)
object_mass = np.random.uniform(0.05, 0.5)  # kg
light_intensity = np.random.uniform(0.5, 2.0)
camera_tx = np.random.uniform(-0.02, 0.02)  # metres
camera_ry = np.random.uniform(-0.1, 0.1)  # radians
```

Went fairly wide because [[Sim-to-real gap]] showed we were bottlenecking on friction and mass especially. But this creates a new problem.

## Concerns

The policy becomes conservative. Too wide a distribution and it learns to move slowly, use high force, avoid commitments. This makes sense - it's hedging against the worst-case friction or a heavy object. But on the real arm, where conditions are actually fairly consistent (same gripper, same objects), this conservatism is wasted compute and slower grasp success.

[[Domain randomization]] works for vision, but soft bodies are different. The compliance itself changes with friction. I'm randomizing them independently, which is unphysical - a gripper that's more compliant should maybe have lower effective friction? Need to think about the correlations.

Also worried I'm just moving the problem. The policy generalises across the randomised range, but what if the real setup drifts outside it? Happened with friction after gripper wear.

#research/sim2real
