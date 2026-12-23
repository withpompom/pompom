---
id: rv08dg
tags: [reference]
---

# Diagram

The control loop, as a flowchart:

```mermaid
flowchart LR
    Camera[Camera frame] --> Sync{Same tick?}
    Force[Force reading] --> Sync
    Sync -- yes --> Model[World model]
    Sync -- no --> Wait[Wait for the next tick]
    Wait --> Sync
    Model --> Planner[Planner: 80 steps, re-plan every 4]
    Planner --> Arm[Arm and gripper]
    Arm --> Camera
    Arm --> Force
```

One grasp, as a sequence:

```mermaid
sequenceDiagram
    participant P as Planner
    participant M as World model
    participant A as Arm
    P->>M: imagine 80 steps
    M-->>P: best plan and its spread
    P->>A: first 4 actions
    A-->>P: new camera frame and force
    Note over P,A: repeat until the object is in the bin
```

A diagram that does not parse stays as text:

```mermaid
flowchart LR
    A --> 
```
