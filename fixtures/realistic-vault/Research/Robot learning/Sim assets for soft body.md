---
id: gg2swf0a3s
tags:
  - research/sim2real
  - research/robot-learning
---

# Sim assets for soft body

## Simulators I looked at

Spent last week testing what's actually available. MuJoCo has a deformable body solver now, but it's new and docs are sparse. PyBullet has soft bodies via DEFORMABLE_MULTIBODY but it's clunky. Tried CoppeliaSim briefly - their cloth simulation is cleaner but overkill for fingers. Isaac Gym doesn't handle deformables well at all, which rules it out since we need batched training eventually.

The crude finger model we have in [[Soft gripper sim data]] is rigid contact + spring damping. Not great, but at least it runs.

## Speed and fidelity

| Simulator | FPS (single env) | Finger contact | Cost |
|-----------|-----------------|-----------------|------|
| MuJoCo deformable | ~80 | Reasonable | Open source |
| PyBullet DEFORMABLE | ~30 | Approximate | Open source |
| CoppeliaSim | ~120 | Good | Paid |
| Rigid + springs (ours) | ~1000+ | Crude | - |

The speed-fidelity tradeoff is brutal. Real-time feedback matters for learning; we need thousands of rollouts. But if the sim doesn't capture finger deformation properly, we hit [[Sim-to-real gap]] hard. I've seen it before - policy looks good in sim, fails on real hardware because contact dynamics are wrong.

The other issue: we don't even have good proprioceptive signals to train on. [[Soft gripper data idea]] suggests logging pressure and deformation during teleop, which would help, but we'd still need the simulator to match that.

## Verdict for now

Not convinced it's worth the effort yet. Keep using what we have for the 40k transitions we've got. Priya suggested waiting for better MuJoCo docs or contributing to [[Tactile sim]] instead - might be more useful than chasing simulator fidelity for something we can't validate properly anyway.

Talk to Okafor about whether we're actually bottlenecked on sim fidelity or just data collection.
