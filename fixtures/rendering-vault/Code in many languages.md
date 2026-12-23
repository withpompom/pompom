---
id: rv06cd
tags: [reference, code]
---

# Code in many languages

## TypeScript

```ts
type Grasp = { force: number; at: number; slipped: boolean };

/** The first slip after a firm hold, if any. */
export function firstSlip(grasps: readonly Grasp[], firm = 1.5): Grasp | undefined {
  let held = false;
  for (const g of grasps) {
    if (g.force >= firm) held = true;
    else if (held && g.slipped) return g;
  }
  return undefined;
}
```

## Python

```python
import numpy as np

def rollout(model, state, actions, *, gamma: float = 0.99) -> float:
    """Discounted return of a plan, inside the model."""
    total = 0.0
    for t, a in enumerate(actions):
        state, reward = model.step(state, a)
        total += (gamma ** t) * reward
    return total
```

## Rust

```rust
#[derive(Debug, Clone, Copy)]
struct Reading { force: f32, tick: u64 }

fn drift(camera: &[u64], force: &[Reading]) -> Option<i64> {
    let c = *camera.first()?;
    let f = force.first()?.tick;
    Some(f as i64 - c as i64)
}
```

## Shell

```sh
# Copy the logs from the arm, newest first, and keep a week
rsync -av --delete arm.local:/var/log/arm/ ./logs/ && find ./logs -mtime +7 -delete
pnpm pompom search "gripper slip" --json | jq '.results[] | .path'
```

## JSON

```json
{
  "run": "r-006",
  "model": { "name": "latent-medium-v2", "horizon": 80, "ensemble": 5 },
  "pads": ["rubber", "ridged"],
  "success": 0.93,
  "notes": null
}
```

## A very long line

```ts
const message = "This single line of code is deliberately far longer than any reasonable editor width, so that we can see whether the block scrolls sideways inside its own box or pushes the whole page wider than the window, which it must never do.";
```

## No language at all

```
plain text in a fence
    with indentation kept
```

Indented code, the old way:

    four spaces in
    and a second line

Inline: `firstSlip(grasps)` returns `undefined` when nothing slips, and `rsync -av --delete` is not to be run carelessly.
