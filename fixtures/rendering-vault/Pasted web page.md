---
id: rv03pw
source: https://example.com/blog/2026/09/why-your-robot-drops-things?utm_source=newsletter&utm_medium=email&utm_campaign=autumn
clipped: 2026-09-30
---
Skip to content



Menu

#### Posted in Robotics · 12 min read

# Why your robot drops things (and what to do about it)
###### By A. Writer, September 2026

![hero image](https://example.com/images/hero-robot-hand-2400x1600.jpg)



Grasping looks easy. It isn’t. In this post we’ll go through the “boring” reasons a gripper lets go: friction, compliance, and the one nobody talks about — **timing**.

Share this:  Twitter  |  LinkedIn  |  Email

### 1. Friction is not a constant



Most simulators treat the coefficient of friction as a single number. Real pads wear, collect dust and warm up. A pad that held 2 N on Monday may hold 1.4 N by Friday.
  
> “The pads were fine,” said the lead engineer. “It was the *table* that changed.”

![[rendering-tall.png]]
*Figure 1: force over a whole shift, in one very tall screenshot.*

##### 1.1 What we measured
We measured slip force every hour for a week (n = 168).
* Monday: 2.0 N
* Wednesday: 1.7 N
+ Friday: 1.4 N
    * after cleaning: 1.9 N

## 2. Compliance


Soft fingers forgive small errors in position. They also make force sensing harder, because the finger itself absorbs part of the load.
Read more: [Soft grippers, a review](https://example.com/reviews/soft-grippers?ref=sidebar&id=8f14e45fceea167a5a36dedd4bea2543)

Advertisement

### 3. Timing ‘matters’ more than you’d think
If the camera frame and the force reading are 30 ms apart, the controller is reacting to a world that no longer exists.<br>That is the whole bug.<br><br>

------

**Related posts**

- [Ten gripper myths](https://example.com/blog/ten-gripper-myths)
- [Why sim-to-real is hard](https://example.com/blog/sim-to-real)
- [Subscribe to our newsletter](https://example.com/subscribe)

© 2026 Example Robotics Blog. All rights reserved. | Privacy | Cookies | Terms
