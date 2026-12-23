---
id: 6rgz1j6mpa
tags:
  - maths
  - maths/linear-algebra
---

# SVD for the gripper data

## The data

Ran SVD on the $M \times N$ matrix of tactile readings from the last three gripper trials. $M = 2400$ time steps, $N = 16$ sensors (four fingers, four taxels per finger). Each entry is pressure in kPa.

Data is mean-centred. Code is in `gripper_svd.py`:

```python
import numpy as np
from scipy.linalg import svd

X = load_tactile_data()  # (2400, 16)
X = X - X.mean(axis=0)
U, s, Vt = svd(X, full_matrices=False)
energy = np.cumsum(s**2) / np.sum(s**2)
```

Singular values: $s = [47.2, 28.1, 19.3, 8.4, 5.1, ...]$ (in kPa units, roughly).

## What the singular values say

First three singular values carry 90% of the energy:

$$\frac{\sum_{i=1}^{3} s_i^2}{\sum_{i=1}^{16} s_i^2} \approx 0.898$$

This means the gripper's contact state lies mostly in a 3-dimensional subspace. Makes sense: thumb opposition, power grip strength, and slip detection probably account for most of the variance.

The tail of singular values is not especially clean, drops off but doesn't plateau. This is where [[Noise in pressure readings]] becomes relevant. Are the small singular values picking up actual contact geometry, or just sensor jitter and pump noise? Need to compare to [[Eigendecomposition reminders]] to understand the spectral structure better.

- [x] Plot scree chart with 90% threshold
- [ ] Ask Priya about denoising: should I threshold the smallest singular values before reconstruction?
- [ ] Check whether whitening helps down the line

## Next steps

- [ ] Project the tactile data onto the first three principal components and visualize the trajectory during grasp
- [ ] Compare reconstruction error with and without thresholding $s_i < 5$ kPa
- [ ] Understand whether this 3D structure is robust across different grip types

Also need to think about how this feeds into [[Tactile in the world model]]. If we use only the top-3 projections as input to the encoder, we lose information but gain noise robustness. Trade-off depends on whether the world model can actually use high-frequency tactile detail, or whether it's mostly predicting from sight anyway.

#maths
