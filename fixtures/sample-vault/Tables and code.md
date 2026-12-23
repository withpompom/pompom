---
id: tc5lmn
tags: [reference]
---

# Tables and code

## A table with alignment

| Model | Parameters | Year |
| :--- | ---: | :---: |
| Small | 12M | 2024 |
| Medium | 350M | 2025 |
| Large | 7B | 2026 |

## Code

```ts
// A wikilink inside code is not a link: [[World models]]
const greeting = "#not-a-tag";
export function rollout(steps: number): number[] {
  return Array.from({ length: steps }, (_, i) => i * 0.1);
}
```

```python
def discount(rewards, gamma=0.99):
    return sum(r * gamma**t for t, r in enumerate(rewards))
```

Inline code is not a link either: `[[Attention]]`, and not a tag: `#research`.

## A task list

- [x] Write the sample vault
- [ ] Check every note renders
