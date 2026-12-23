---
id: 5w2ssh6dk8
---

# Finger tracking camera

Need to sort this out properly before we run more grip tests. The current setup is useless.

## Options

Looking at cheap USB cameras that can do 60 fps minimum. Logitech C920 is the obvious choice - widely used, reliable, costs ~£40. Gets 60 fps at 720p which is fine for our resolution. Alternative is the Razer Kiyo but it's overkill for this and more expensive.

The key constraint is that [[Marker tracking script]] needs consistent frame rate. When it drops below 60 fps the timestamp calculations go wrong and we get jittery angle outputs. C920 is solid on this.

Might also need ND filter or housing to deal with the lighting issues (see below). Factor that in.

## Mounting

The current jig is genuinely terrible. The camera mount flexes every time we move the gripper, so the markers drift in frame between trials. Makes it impossible to compare sequential tests properly.

Need a rigid aluminium rail system, probably 30mm profile. Can bolt the camera to a fixed bracket that clamps onto the test frame itself rather than the table. This adds maybe £60-80 and a day of fab work. Worth it.

Also need to think about focal length. The C920 has a fairly wide FOV (78 degrees). Should be fine but I'll do a quick test of the working distance and depth of field before committing.

## Lighting problems

This is annoying. Lab lights flicker at 50 Hz and create banding in the footage, plus they're too dim for clean marker detection. The [[抓鸡蛋测试]] runs last week showed this - the algorithm struggled when we accidentally turned off the overhead lights.

Ring light would help but adds complexity. Simpler: get a cheap LED panel (Neewer or similar, ~£30) and mount it on the jig next to the camera. Diffuse it to avoid specular reflections off the gripper itself.

Alternative is to do IR markers and an IR LED ring, but that feels like overengineering for this stage.

#project/gripper #hardware
