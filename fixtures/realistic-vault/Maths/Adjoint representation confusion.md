## What I think it does

The adjoint map $\text{Ad}_g$ takes a tangent vector (element of the Lie algebra) and expresses it in a different frame. So if I have some infinitesimal generator $X \in \mathfrak{so}(3)$ - representing a small rotation - then $\text{Ad}_g(X) = gXg^{-1}$ tells me what that same rotation looks like from the perspective of frame $g$.

The formal definition is: if $\exp(tX)$ is a curve in the group, then $\text{Ad}_g(\exp(tX)) = g \exp(tX) g^{-1} = \exp(t \text{Ad}_g(X))$. So the adjoint action commutes with the exponential map somehow. That part actually makes sense - you're conjugating in the group, which induces an action on the algebra.

Maybe the intuition is: if you want to know how a tangent vector "looks" after you've moved your reference frame by $g$, you conjugate it. Like a change of coordinates but for Lie algebras.

## Where I get lost

Why does conjugation give us the right answer? I can follow the algebra but the geometry doesn't click. If $g$ is a rotation matrix, conjugating a skew-symmetric matrix $X$ by $g$ gives another skew-symmetric matrix - fine. But *why* is this the correct way to transfer information between tangent spaces?

- [ ] Redo the derivation of $d\Phi_g|_e$ where $\Phi_g(h) = ghg^{-1}$ is conjugation
- [x] Check that $\text{Ad}_g$ is actually a linear map (yes, it distributes over addition)
- [ ] Look at concrete example: $SO(3)$, pick $g$, compute $\text{Ad}_g(X)$ for simple $X$

I think my problem is I haven't properly internalized [[Lie groups for rotations]]. The whole machinery of how the tangent space at identity relates to tangent spaces elsewhere feels shaky.

## Reading list

- Hall, Lie Groups, Lie Algebras, and Representations, ch 3-4 (especially the adjoint representation section)
- Revisit Nakahara ch 1.5 on Lie groups, the part about left-invariant vector fields
- Bloch, Nonholonomic Mechanics and Control, ch 2.1 (applications to mechanics might make it concrete)
- My own notes on [[Lie groups for rotations]] - need to sit with them longer

#maths #maths/linear-algebra
