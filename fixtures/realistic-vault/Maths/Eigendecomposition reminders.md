---
id: ej7sav5m1n
tags:
  - maths/linear-algebra
---

## Spectral theorem

For a symmetric matrix $A$, the spectral theorem says we can decompose it as $A = Q \Lambda Q^T$ where $Q$ is orthogonal (columns are orthonormal eigenvectors) and $\Lambda$ is diagonal (eigenvalues on the diagonal). This is clean because:

- All eigenvalues are real
- Eigenvectors are orthogonal to each other
- The matrix is fully determined by these eigenvalues and directions

This doesn't just work mathematically; it's actually how the data behaves. See [[特征值与特征向量]] for the intuition in Chinese.

The decomposition is unique (up to sign and ordering), which makes it useful for interpretation. You're literally finding the principal axes of your data.

## PCA connection

PCA is just eigendecomposition of the covariance matrix. If $X$ is data (columns centered), then:

$$C = \frac{1}{n} X^T X$$

The eigenvectors of $C$ point in directions of maximum variance. The eigenvalues tell you how much variance lives in each direction. That's why you can drop the small eigenvalues and keep 90% of the information: you're projecting onto the subspace spanned by the top eigenvectors.

This is what we should be doing with the soft gripper data, see [[SVD for the gripper data]]. Priya mentioned the tactile readings have a lot of structure; eigendecomposition of the covariance (or equivalently SVD on the raw data matrix) will show us what's actually happening.

## Caveats for non-symmetric matrices

Non-symmetric matrices break this nicely. Eigenvalues can be complex. Eigenvectors aren't orthogonal. You lose the clean geometric picture.

That's why SVD exists: it works for any matrix and gives you orthogonal left and right singular vectors. If you have a rectangular data matrix, SVD is the move, not eigendecomposition.

For our gripper work, use SVD when the matrix isn't square. Keep the spectral theorem in mind for covariance matrices (always symmetric) and model analysis.

(Made note on [[2026-08-11]] to ask Tom about whether he's been careful about this.)
