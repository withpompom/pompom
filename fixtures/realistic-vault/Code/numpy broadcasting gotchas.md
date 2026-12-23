---
id: hbrtft2pqc
tags:
  - code/python
---

# numpy broadcasting gotchas

Silent broadcasting of (N,) against (N,1) has burned me twice. Shapes look fine but semantics go wrong.

```python
x = np.array([1, 2, 3])  # (3,)
y = np.array([[1], [2], [3]])  # (3, 1)
z = x + y  # broadcasts to (3, 3) not (3,) -- oops
```

Habit: always assert shapes before operations, especially when mixing batch and feature dims. Better yet, use [[einsum reminders]] or explicit reshape to keep dims clear.
