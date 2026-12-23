---
id: 3e1trcrbh9
tags:
  - work/meeting
  - work
date: 2026-07-16
attendees: [Qiao Lin, Priya, Tom, Wei]
---

# 2026-07-16 Sim-to-real sync

## Attendees and context

Met with Priya, Tom, Dr Okafor. 90 mins in the lab kitchen because someone had booked the meeting room. Spent the whole time on the gripper sim-to-real gap. This is frustrating because the world model works decently in simulation (validation loss plateauing around 0.031 m/s²) but grasp success drops sharply: 82% in PyBullet, 51% on the real gripper. We need to understand why before scaling up the learned policy.

Compared with [[2026-07-08 Wei 实验结果]] and [[2026-07-15 Gripper 测试结果]], the pattern is clear: soft deformable objects succeed more often, but smooth/slippery surfaces (plum, bottle) cause failures. The texture mismatch between sim fingertips and real silicone is a big part of it.

## The gap

The 31 percentage point drop is too large to ignore. Priya's hypothesis: the world model learned contact dynamics on the sim gripper (smooth, hard), so when it encounters real silicone with higher friction and compliance, the predicted contact forces are wrong. Tom ran 200 trials last week and logged everything: contact force magnitude, contact duration, object pose at grasp start and end.

Decomposing the failures:
- 40% slip during grasp (object moves in gripper after contact)
- 35% contact too weak (predicted force too low, gripper releases before secure grip)
- 20% trajectory collision (rare but happens)
- 5% sensor noise / logging errors

The slip cases are worst. In sim, we get micro-slip maybe 5% of the time. In reality it's closer to 30% for the hard objects.

Key insight from Okafor: we're not actually validating the world model on real data. We trained it only on sim rollouts. Adding real grasp trajectories to the training set would help, but that's expensive. First we need to narrow down whether this is:
1. Contact model wrong
2. Gripper geometry / calibration wrong
3. Friction coefficients off

## Error decomposition

Built a simple error attribution. For each failed grasp, we compute what the world model predicted vs. what actually happened:

| Error source | Count | % of failures | Confidence |
|---|---|---|---|
| Contact force magnitude | 28 | 42 | High |
| Contact normal direction | 8 | 12 | Medium |
| Friction coefficient | 15 | 23 | High |
| Fingertip compliance | 10 | 15 | Low |
| Other | 6 | 8 | - |

The friction one is interesting. We set $\mu = 0.4$ in PyBullet (dry silicone-on-plastic), but real silicone on the bottle is probably closer to $\mu = 0.25$ when wet or cold. Measuring friction properly would take time.

Tom also computed per-object statistics. The bottle (smooth acrylic, mass 0.15 kg) has the highest error: predicted slip is $< 0.5 \text{ mm}$, actual is $5$-$8 \text{ mm}$.

$$\Delta \mathbf{p}_{\text{slip}} = \int_0^T \frac{\mathbf{f}_{\text{tangent}}(t)}{\mu \mathbf{f}_{\text{normal}}(t)} dt$$

This integral is what we're getting wrong.

## Calibration script

Wrote a Python script to run structured experiments: vary gripper finger separation, closing speed, and object stiffness, measure actual contact forces with the force-torque sensor. Data goes to CSV. Takes about 2 hours for 100 trials. Tom will run this tomorrow morning.

```python
def calibration_trial(target_separation, close_speed, object_id):
    """Single calibration grasp."""
    gripper.open(target_separation)
    time.sleep(0.5)
    object_pose = get_object_pose(object_id)
    gripper.close(speed=close_speed)
    
    # Log forces at 100 Hz while closing
    forces = []
    for _ in range(200):  # 2 sec
        f_normal, f_tangent = ft_sensor.read()
        forces.append((f_normal, f_tangent))
        time.sleep(0.01)
    
    success = gripper_has_object(object_id)
    return {
        'separation': target_separation,
        'speed': close_speed,
        'object': object_id,
        'success': success,
        'forces': forces,
        'final_pose': get_object_pose(object_id)
    }
```

Once we have the data, Priya will fit a new friction model. Then re-collect 50 grasp demos and retrain the world model.

> [!warning]
> Do NOT run the script on the gripper with Wei present. Last time there was confusion about which hand was moving.

## Decisions

- We are NOT trying to fix the sim gripper geometry right now. That's a rabbit hole.
- We ARE collecting real calibration data this week. The script is written; forces will be logged.
- Retraining the world model is blocked on this data. Priya will handle the friction fit.
- For now, we keep using the 51% policy as a baseline. It's not great, but it's real.
- Tom's going to also look at [[2026-07-09 世界模型讨论]] again, specifically whether the 16-step prediction horizon is making us worse at contact. Maybe for grasping we need to predict only 4-6 steps and retrain.

## Action items

- [ ] Tom: run calibration script tomorrow 08:00, log everything, upload CSV to the shared folder
- [x] Qiao: write the calibration script (done)
- [ ] Priya: fit friction model once data arrives, turnaround 3 days
- [ ] Priya: collect 50 new real grasps after friction fit, plan the objects
- [ ] Tom: retrain world model with new data, test on validation set
- [ ] Qiao: create [[Sim-to-real checklist]] so we don't repeat this mess with the next gripper version

Also: tell Wei to focus on soft objects only for now. The bottle failures aren't his fault; it's the model.
