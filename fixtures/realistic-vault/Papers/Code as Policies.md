---
id: 4hwyakb0gh
authors: Liang et al.
year: 2022
venue: ICRA 2023
read: 2024-11-14
---

## Summary

LLM generates Python code that calls perception and control APIs as an end-to-end policy. The idea is simple: given a task description, the model writes executable code that reads camera frames, extracts objects, and generates robot commands. It's elegant in how direct it is. #paper #research/robot-learning

## Good

The approach is genuinely clever for pick-and-place in clutter where you need to reason about spatial relationships. Binding the LLM output directly to code means the reasoning stays interpretable - you can read what the policy is trying to do. The perception-action loop is tight. Using in-context examples to teach the model the API surface works better than I expected.

```python
objects = perceive_scene(image)
target = find_object(objects, "red cube")
move_to_safe_height()
move_gripper_to(target.position)
grasp_and_lift()
```

That's basically what it does, and on rigid-body tasks it's surprisingly robust.

## Not so good

Breaks immediately when you need force control. Our soft gripper is contact-rich - the whole point is that compliance and deformation give you information. An LLM policy that only reads vision and issues position commands will overshoot, tear materials, lose delicate objects. The model has no way to represent "feel the resistance" or "modulate grip based on tactile feedback." It's writing open-loop commands in a closed-loop world.

Also: the code it generates is often brittle. Small changes in the scene break it because the LLM is doing ad-hoc imperative programming, not learning a generalizable skill. Compare this to [[SayCan]], which composes learned primitives, or [[PaLM-E]], which is multimodal - both ground the language in something more flexible. Even [[VoxPoser]] at least builds value maps from vision.

For our gripper work, I'd need to extend this with tactile APIs and force feedback. But then the LLM has to write code that reasons about high-dimensional force signals in real time, which... it won't do well.

## Compare with SayCan

[[SayCan]] is smarter because it doesn't ask the LLM to write the control primitives themselves. It proposes skills and lets value functions trained on real data ground them. Less interpretability, but far more robust to contact and uncertainty. That's closer to what we need.
