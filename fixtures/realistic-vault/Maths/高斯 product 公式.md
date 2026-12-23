# 高斯 product 公式

两个高斯密度的乘积 $p(x) \propto \mathcal{N}(x | \mu_1, \sigma_1^2) \mathcal{N}(x | \mu_2, \sigma_2^2)$ 仍然是高斯（未正规化）。用 precision 加权平均：

$$\mu = \frac{\sigma_1^{-2} \mu_1 + \sigma_2^{-2} \mu_2}{\sigma_1^{-2} + \sigma_2^{-2}}, \quad \sigma^{-2} = \sigma_1^{-2} + \sigma_2^{-2}$$

This is the **core of [[Kalman filter]]** update step - combining prediction and measurement with uncertainty weighting. The information form (precision matrix) makes it cleaner than the covariance form. Related: [[Woodbury identity]] for inverting sums. #maths #maths/probability

- [x] Looked up the formula
- [ ] Rederive from scratch with quadratic form, need a quiet afternoon
- [ ] Check connection to information filter
