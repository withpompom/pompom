---
tags:
  - project/gripper
---

## Objects

| Object | Weight | Surface | Notes |
|--------|--------|---------|-------|
| Egg | 50g | Shell, delicate | Raw; need to avoid crushing |
| Tennis ball | 57g | Fuzzy rubber | Compressible, medium grip |
| Mug | 340g | Ceramic, smooth | Cylindrical handle; common household |
| Tomato | 100g | Waxy, yielding | Ripe; similar to egg in fragility |
| Key | 25g | Metal, smooth | Very small; thin profile |
| Sponge | 80g | Porous, soft | Highly compressible; low friction |
| Orange (橘子) | 150g | Textured peel | Slightly firm; good grip reference |
| Screwdriver | 95g | Metal/plastic, textured handle | Asymmetric; shaft vs handle |
| Glass bottle | 450g | Smooth glass | Cylindrical; heavier than mug |
| Plastic water bottle | 200g (empty) | Smooth plastic | Deformable under pressure |
| Piece of ginger (生姜) | 45g | Knobbly, rough | Irregular shape; familiar object |
| Wooden spoon | 60g | Wood, textured | Long and thin; lever moment |

## Why these

Testing across size, weight, surface texture and deformability. Everyday objects mean the gripper needs to handle real-world variety without special gripper design. The range should tell us where our pressure control works well and where it breaks down. Heavier items (bottle, mug) test load capacity. Delicate items (egg, tomato) stress the pressure algorithm. See [[Grasp success table]] for baseline performance on some of these.

The fragile objects are most interesting right now. We're still tuning the control loop. [[抓鸡蛋测试]] showed 9/10 success but we crushed one badly. Sponge and soft plastic will show if the problem is just stiff objects or if we're generally over-gripping. Small objects (key, ginger) test sensor resolution and minimal-width grasping.

## Expected failures

Key will probably drop. Geometry is awkward and weight is low; very little contact area. Soft plastic bottle might deform unpredictably during grip - either slips or we over-grip trying to hold it.

Egg will still be risky until we refine the control. Tomato slightly safer but similar pressure window. Sponge might surprise us - if we can grip that without crushing, we'll know the pressure sensors are working better than I think.

Ginger's knobbly shape will be unstable. Might need multiple attempts to find a grasp point.
