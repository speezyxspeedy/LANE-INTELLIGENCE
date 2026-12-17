# Algorithm specification

Resolve destination and origin coordinates, query spatial grid cells, filter by exact Haversine radius and hard constraints, and request provider estimates for a capped shortlist. Evaluate prediction, evidence and stress at each candidate ETA. Rank all eligible results and return breakdowns. During allocation re-read the shortlist and rerank against transaction snapshots.

Greedy assignment processes one request at a time. The research batch optimizer uses residual shortest paths on a driver-to-zone flow network with fixed candidate costs and zone capacities. It maximizes assignments before minimizing their combined cost. The batch solution is a static upper comparison for an explicitly frozen model, since changing state affects individual costs.

A survey snapshot includes all physical occupancy at its timestamp. Community reports are evidence and enter review separately. Platform sessions are user-reported events checked for location proximity and consistency.
