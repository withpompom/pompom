---
tags:
  - project/gripper
  - hardware
status: idea
---

## Idea

想试试 EGaIn liquid metal strain sensor 在 gripper 手指里面。The idea is to embed a thin channel of eutectic gallium-indium alloy inside the silicone finger and measure resistance change as it deforms. 材料本身 elastic，导电性好，温度系数也可以接受。

本质上就是：when the finger bends or compresses，channel elongates or compresses，resistance changes。We can read it out with a simple bridge circuit，no fancy electronics needed。The resolution should be OK for detecting contact forces in the 0.1 to 10 N range.

Initially thought about [[Wei tactile idea]] - camera inside the finger is clever but doubles the size，defeats the purpose. This is simpler. We need something that fits inside a 2 cm diameter finger without adding volume.

> 液态金属的好处是 follow the deformation perfectly，no hysteresis like resistive foam sensors.

## Fabrication

Channel width 0.5 mm，depth maybe 0.3 mm。Can route it with a CNC mill in a silicone mold or cast into the finger during pouring. Probably easier to mill the mold in wax or 3D print in resin，then cast silicone around an injection-molded EGaIn "wire".

Actually，EGaIn doesn't flow like mercury - it's viscous. Need to think about how to inject it cleanly without air bubbles. Could pre-fill the channel with EGaIn and seal both ends，then let it equilibrate over a day or two. Or inject through a syringe with a needle，但是 pressure might cause it to squirt out elsewhere.

Electrical connections are the fiddly bit. Need two contacts at each end of the channel. Could use solder（焊接）to tin some copper wire leads，then press them into tiny wells in the channel. Or just make the channel wider at the ends and press thin copper foil pads in.

- [x] Design channel geometry in CAD
- [ ] Test EGaIn injection method on dummy silicone sample
- [ ] Build the mold for one finger
- [ ] Cast a full prototype and measure resistance curve

估计耗材成本不高 - EGaIn 一克几块钱，silicone 便宜，copper wire 几毛。

## 风险

**Leakage is the big one.** If there's any crack in the silicone or a joint breaks down，EGaIn leaks out and you've got a conductive puddle. It's not toxic like mercury but it's messy and expensive to lose.

接头处 most vulnerable. Need to seal the copper leads properly - maybe epoxy around them? But epoxy can shrink and crack. Could try a small blob of liquid silicone injected around the joint to encapsulate it. Or use a stainless steel or titanium tube as a ferrule - much better mechanical support.

Also, EGaIn is somewhat reactive. It forms an oxide skin which is actually good - prevents spreading - but if you scratch or stress it repeatedly，oxidation layer breaks and you get instability. 需要测 long-term resistance stability under cycling.

Temperature drift - EGaIn has a resistivity temperature coefficient around -0.4%/K，so need to either:
- Compensate in software using the pressure sensor data（see [[Pressure sensor choice#Decision]] for why we went with MPX5100）
- Keep the chamber thermally stable - not hard in the lab but field use might be an issue

Cost per gripper might balloon if any sensor fails and you're replacing fingers repeatedly.

## Alternatives

Could go with a more conventional resistive foam（导电泡沫），but hysteresis is annoying and they degrade. Have used them before，never satisfied.

Capacitive sensing - capacitance changes with deformation. Could embed a parallel plate capacitor in the finger. Much simpler manufacturing，no leakage risk，temperature stable. But small capacitances are noisy unless you have a good AC bridge. Would need to shield the wiring carefully.

Optical - fiber Bragg grating embedded in the finger. Measures strain directly. Very accurate but expensive sensors and needs special interrogator electronics. Overkill for a prototype.

磁阻式（magnetoresistive）sensor inside the finger...but that needs a magnet and a separate sensor module，adds complexity too.

Right now 觉得 EGaIn 最简洁，if we can solve the leakage problem.

## 结论

值得花时间试一下。The risk is containment，not the sensing principle itself. Start with a single dummy finger，no integration with the gripper yet - just bench test the fabrication method and measure the resistance-strain curve.

Decision: go ahead with the injection method on a test sample next week. 一旦 confirm 能稳定地注入 EGaIn 不漏，then design the mold for real fingers.

If it works，very elegant solution. If leakage turns out to be fatal，pivot to capacitive sensing.
