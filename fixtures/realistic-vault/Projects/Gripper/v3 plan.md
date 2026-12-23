---
tags:
  - project/gripper
  - todo
status: active
version: v3
---

## Goals

The v3 is about proving we can do two things: stable grasping at lower pressure (60 kPa instead of the 80+ we've been pushing), and embedded proprioceptive sensing so the gripper actually knows what it's holding. Target payload is 500 g, which gets us past the egg-and-mug stage that [[Demo prep]] will need anyway. This needs to work before the lab demo in early June.

Pressure reduction matters because 60 kPa is closer to what we'd use in a real system. The current setup is overspecced. Also want to move away from external sensors - the whole point of soft robotics is you embed the sensing.

## Design

Three fingers instead of two. The v2 worked better than v1 because of [[v2 design changes]], but three gives us better stability and more symmetry for grasping small objects. Each finger follows the same mould pattern.

The key innovation is a strain-limiting layer: a thin fabric (looking at 0.5 mm nylon, maybe polyester) embedded in the silicone wall about 2 mm from the outer surface. This constrains radial expansion without blocking the bending we need. Stops the fingers ballooning out and wasting pressure.

- [x] Model the strain layer geometry in CAD
- [ ] Print finger moulds with the fabric reinforcement geometry
- [ ] Test layer thickness and material on v3_test_01

Base plate stays stiff - we learned that from v2. Single air inlet is fine. Need to be careful with the silicone pour when the fabric is in place; it's easy to get air pockets around the edges.

## Materials

[[Parts list v3#Silicone and printing]] has the full breakdown, but the silicones are:

- Ecoflex 0030 for the fingers (same as v2, good elasticity)
- Sorta-Clear 40A for the base (stiffer, less creep)

The fabric I'm still testing. Initial batch from a textiles supplier in Hackney came through, but need to check adhesion to the silicone. May need to pre-treat with a primer.

| Component | Quantity | Notes |
|-----------|----------|-------|
| Ecoflex 0030 | 1 kg | Finger chambers |
| Sorta-Clear 40A | 250 g | Base plate |
| Nylon fabric, 0.5 mm | 0.5 m | Strain limiting |
| Silicone tubing, 4 mm ID | 5 m | Air lines |
| Connectors | 12 | Various fittings |

## Sensing

Using [[Pressure sensor choice]] - the MPX5100 makes sense for our range. Want two sensors: one for the main chamber and one for monitoring the base plate pressure (that's new, trying to detect slip/loss of seal).

Each sensor sits in a small silicone pocket built into the base. The wiring runs out to an Arduino for now; that's good enough for testing. This is the part that will take time - getting clean, repeatable signals. The silicone is conductive enough that we need to be careful with shielding.

> [!warning]
> The cavity for sensor embedding needs to be dead accurate. Even 0.5 mm off and we either get air gaps or sensor crush during assembly. Print a test version first.

- [ ] Design sensor pockets in CAD
- [ ] Print base plate with embedded sensor wells
- [ ] Test sensor response curve with the strain layer in place
- [ ] Calibrate against external pressure gauge

## Schedule

June demo is non-negotiable. That means:

- End of April: first complete v3 assembly (messy, won't work perfectly)
- Mid-May: second iteration with fabric strain layer dialled in
- Late May: sensing working and calibrated
- Early June: three polished units ready, [[Demo prep]] list checked

That's tight but not impossible if the fabric doesn't surprise us too much.

- [x] Order materials (done, most arriving this week)
- [ ] Get test moulds printed
- [ ] First press fit test by April 22
- [ ] Sensing prototype by May 5

## Open questions

How much do we lose in payload if we go to 60 kPa? The strain layer should help, but the numbers are theoretical. Need to test on something that actually matters - the 橘子 from last week's demo prep notes.

Fabric adhesion is the other unknown. Silicone doesn't wet nylon well. Might need a coupling agent or mechanical keying (roughing up the surface). Sam suggested I look at how they do reinforced silicone in medical devices, but that's probably overkill.

Should we tell Okafor about the fabric idea now, or wait until we have one working finger to show? She'll have opinions. Maybe safer to get v3_test_01 working first then do a proper lab meeting about it.
