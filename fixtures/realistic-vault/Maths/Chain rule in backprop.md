---
id: kn6hbqdmg7
tags:
  - maths/linear-algebra
---

# Chain rule in backprop

Just composition of linear maps. If $y = f(g(x))$, then $\frac{dy}{dx} = \frac{dy}{dg} \frac{dg}{dx}$.

In networks: output loss $L$ depends on parameters through layers. Backprop multiplies [[Jacobians]] right-to-left:

$$\frac{\partial L}{\partial \theta} = \frac{\partial L}{\partial y_n} \frac{\partial y_n}{\partial y_{n-1}} \cdots \frac{\partial y_1}{\partial \theta}$$

Never form the full matrices - too expensive. Instead compute vector-Jacobian products $v^T J$ (shape $(1, d_{in})$), chain them backwards. Each layer just needs to define the VJP. #maths/linear-algebra
