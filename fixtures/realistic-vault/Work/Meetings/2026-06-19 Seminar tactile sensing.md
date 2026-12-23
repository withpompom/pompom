---
id: 7f0xzpw8sk
tags:
  - work/meeting
date: 2026-06-19
---

## Talk notes

Seminar on gel-based tactile sensors from the UCL group. Main takeaway: vision through the gel is the key - they're getting surprisingly good spatial resolution with standard cameras. The gel acts as both the contact surface and the optical medium.

Gel thickness matters more than I expected. They showed that 4-5mm gives best sensitivity without losing detail, but anything thicker and you lose the fine features. Illumination is tricky - backlighting works better than ring lights for this setup, though you get more noise in bright ambient conditions.

> "The gel is doing all the work. Everything else is just reading what the gel tells you."

They mentioned using a smartphone camera for prototyping, which is actually brilliant for iteration. Also discussed hysteresis in the gel memory - takes about 200ms to fully relax after contact. Relevant for grip control.

- [x] Look up their paper on multi-wavelength imaging
- [ ] Check if we can borrow their sample gels for testing

#work/meeting

## Ideas for the gripper

This could work really well inside our fingers. The [[2026-06-04 软体夹爪进度|软体]] prototype has enough space in the fingertips - we could embed a small camera and gel interface without major redesign. Would give us real-time contact feedback, which beats just pressure sensors.

Main concern: keeping the gel stable inside a soft structure under repeated use. They mentioned casing materials - maybe silicone encapsulation? Also need to think about where backlighting goes. Could do LEDs along the finger edge.

- [ ] CAD sketch of camera + gel cavity in finger
- [ ] Ask Priya if she's seen this done with soft actuators before

## Who to email

- Priya - check if she knows the UCL group, might have useful contacts
- Dr Okafor - mention the gel thickness findings, relevant to our grip specs
- Tom - he's been looking at sensor fusion, this might interest him

See [[2026-06-19]] for reminder to follow up with UCL about sample materials.
