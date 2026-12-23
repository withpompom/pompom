---
id: bcz49brz08
tags:
  - code
  - code/python
---

# type hints I actually use

Shape annotations (jaxtyping style) - actually catch bugs. `Path` for file args. `Optional` when it matters. Everything else Wei called me out on in [[Wei 的 code review]] was just noise - generic types for internal functions, Union when Optional would do. The cognitive load isn't worth the false sense of safety.
