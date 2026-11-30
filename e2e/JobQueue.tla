---- MODULE JobQueue ----
\* A job queue that counts the jobs it finished: large enough (48 chart states) to open folded by phase.
EXTENDS Naturals
VARIABLES stage, done
vars == <<stage, done>>
Init == stage = "waiting" /\ done = 0
WorkerTakesAJob == stage = "waiting" /\ stage' = "running" /\ UNCHANGED done
TheJobFails == stage = "running" /\ stage' = "retrying" /\ UNCHANGED done
TheQueueRetries == stage = "retrying" /\ stage' = "running" /\ UNCHANGED done
TheJobFinishes == stage = "running" /\ done < 15 /\ stage' = "waiting" /\ done' = done + 1
Next == WorkerTakesAJob \/ TheJobFails \/ TheQueueRetries \/ TheJobFinishes
Spec == Init /\ [][Next]_vars
TypeOK == stage \in {"waiting", "running", "retrying"} /\ done \in 0..15
FewerThanFifteen == done < 15
====
