---- MODULE Dup ----
\* One name for two rules: Low is an INVARIANT and a PROPERTY, and both break.
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x' = (x + 1) % 4
Spec == Init /\ [][Next]_x
Low == x # 0
====
