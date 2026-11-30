---- MODULE Sync ----
\* Two regions that change together: the first move changes both, the second stays inside both labels.
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x' = (x + 1) % 3
Spec == Init /\ [][Next]_x
Small == x < 2
====
