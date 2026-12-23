---
tags:
  - maths/linear-algebra
---

# Positive definite matrices

Quick checklist for when I need to verify PD:
- All eigenvalues $\lambda_i > 0$
- Cholesky decomposition $A = LL^T$ exists (no breakdown)
- Quadratic form: $x^T A x > 0$ for all $x \neq 0$
- For covariance matrices: must be PSD at minimum (eigenvalues $\geq 0$), PD if full rank

$$A \text{ is PD} \iff \text{all leading principal minors} > 0$$

Remember: covariance can be singular if features are linearly dependent. Check rank before assuming invertibility. #maths/linear-algebra
