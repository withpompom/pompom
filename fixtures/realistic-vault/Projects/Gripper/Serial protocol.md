---
id: xaz7czjq5z
tags:
  - project/gripper
---

Laptop-Arduino protocol for the soft gripper. Simple text commands: `P<ch><kPa>` sets pressure on channel (0 or 1), `S` dumps all sensor readings. Newline terminated, 115200 baud.

```
P0<space>50\n     # Set ch0 to 50 kPa
P1<space>30\n
S\n               # Get sensor dump
```

See [[Valve driver code]] for the solenoid side and [[gripper serial bug]] for why we needed framing in the first place. Worked out the protocol properly on [[2026-09-06]].
