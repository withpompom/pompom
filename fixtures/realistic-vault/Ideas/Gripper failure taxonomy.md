---
tags:
  - idea
  - writing
---

# Gripper failure taxonomy

## Categories

Four main failure modes so far:

**Slip**: object falls from grasp during lift or manipulation. This is what we usually care about - it's "failure" in the task sense. Happens mid-grasp or at the moment we try to retract. Could be loss of contact pressure, or the object just slides through because we never had enough grip force to begin with.

**Burst**: chamber ruptures. We know from [[Burst pressure test]] that the 2.5 mm wall fingers fail around 110 kPa, usually at the base near the inlet. In operation this happens when we over-pressurize chasing a slip, or when the object is particularly hard/sharp and concentrates load. Expensive because we have to replace the whole finger.

**Creep**: gradual pressure loss over seconds to minutes. The chamber softens or the seal leaks and we lose grip force. Noticed this more with the silicone batches from February - need to track material properties better. Related to temperature and dwell time under load.

**Sensor drift**: pressure or strain readings become unreliable. The FSR can shift baseline, especially after thermal cycling. Makes it hard to know if we're actually gripping or if the sensor is just lying. Technically not a gripper failure but makes it impossible to know if the grasp is real.

Also a catch-all **Other**: jams, connector issues, the finger folds weird, etc. Rare but memorable.

## Counts from 60 trials

This is from the last batch of systematic tests with v3 prototype A, all using the silicone that actually cured properly.

| Failure mode | Count | Frequency | Notes |
|---|---|---|---|
| Slip | 23 | 38% | Dominant problem. Mostly with slippery objects like 橘子 and sponge. See [[Grasp success table#Next objects]] |
| Creep | 12 | 20% | Pressure drops 10-30 kPa over 30 sec. Worse when ambient is cold (lab is bloody freezing in mornings) |
| Sensor drift | 10 | 17% | FSR baseline shifts, can't trust reading. Usually recovers if we power cycle but annoying mid-trial |
| Burst | 7 | 12% | All at inlet base, all above 130 kPa commanded (we shouldn't go that high but sometimes the controller overshoots) |
| Other | 8 | 13% | Connector loosened (3×), finger fold (2×), sudden pressure spike no obvious cause (3×) |
| **Success** | **0** | **0%** | Hmm actually we need to define what success looks like |

Wait, that can't be right. I need to separate "trial ran without technical failure" from "task succeeded". Marta was saying the same thing - we're conflating gripper failures with task failures. [[Failure log]] should help with this once we actually keep it consistently.

## Figure ideas

- [ ] Stacked bar chart: failure mode vs object type. Should show that slip dominates for smooth/round objects while burst is rare but concentrated in hard objects.
- [x] Time series of pressure during a failed trial: shows the signature of each mode. Slip has a sudden pressure drop. Creep is gradual. Sensor drift is noise.
- [ ] Gripper cross-section diagram highlighting failure locations: burst at inlet, creep at seal (which seal exactly?), slip at contact surface.
- [ ] Heatmap of failure frequency vs (pressure, dwell time, object hardness). Might reveal interactions we're not seeing.

The time series one would be good for the paper. Show three example failures side-by-side. Tom said the figure needs to be "visually interesting" which I think means he wants more than boxes and lines. Could add photographs of the actual burst sites - we have good close-up photos from the burst pressure tests, shows the silicone tearing at the base in a clean way.

## Missing cases

We haven't tested failure modes under:

- Variable temperatures. The lab gets to 18°C some mornings and 25°C on sunny afternoons. Creep might be much worse in cold.
- Real-world contact surfaces. Everything so far is our test objects - smooth wood table, or the standard test objects from [[Grasp success table#Next objects]]. What about fabric, wet surfaces, something warm?
- Long dwell times. Trials are usually 30-60 seconds. What if we grip and hold for 10 minutes? Does creep become catastrophic?
- Repeated grasp cycles. We haven't looked at fatigue in the silicone. Does the burst pressure degrade after 50 successful grasps?

Also I should properly track which batches of silicone correspond to which trials. The batch from March that never cured - we should know if we're still affected by that or if it's fully replaced. Need [[Failure log]] for this.

One more thing: we're calling this "gripper" but [[Soft gripper naming]] hasn't settled on final name. If it's going to be 'Mantou' officially I should probably start using that in notes and figures instead of v3 or the generic "gripper".
