# Mathematical model

All timestamps are epoch milliseconds. Distances are metres and times in the objective are minutes. LANE uses Nagpur local wall time (UTC+05:30) for parking schedules. Equal opening and closing times mean all day. Overnight windows belong to their opening day.

## LANE-OCC & LANE-PRED

For capacity C and surveyed occupied count S at epoch s, replay distinct signed events in (s,t], clamping after each transition. F = C − O. A new survey supersedes earlier events. A sample records external arrivals and all departures per minute by hour. Forecast rates use an exponential moving average with weight 0.35 and shrink hour-specific rates toward all-hours priors. Cold start assumes no unobserved flows and reports reduced evidence. `F(t+T) = clamp(F + departure(T) − externalArrival(T) − activeIntents(t+T), 0, C)`. The active window includes arrivals up to the evaluation horizon whose tokens have not expired. A separate conservative headroom check counts all unexpired tokens.

## LANE-TRUST

Evidence Q in [0,1] weights freshness 0.45, independent sources 0.15, agreement 0.15, location quality 0.10 and source history 0.15. Multiply by `1 - 0.45 * unknownRisk`. Freshness decays exponentially with a 120-minute half-life. `Risk = clamp(0.7/(1+expectedFree) + 0.3(1−Q), 0, 1)`. These are heuristic scores.

## LANE-TRAFFIC

Given traffic-aware travel time `T_live` (seconds) and baseline static duration `T_static` (seconds):

- `TrafficDelay = max(0, T_live − T_static)`
- `DelayIndex = clamp(TrafficDelay / max(T_live, 1), 0, 1)`

`DelayIndex` is a normalized delay-based indicator, not a direct measurement of physical traffic density. When `trafficAware` is false, `TrafficDelay = 0`, `DelayIndex = 0`, and coverage is reported as `UNAVAILABLE` with route segments typed as `UNKNOWN`. Speed-reading intervals (`NORMAL`, `SLOW`, `TRAFFIC_JAM`, `UNKNOWN`) compute distance-weighted congestion exposure ratios across polyline segments. Route switching applies hysteresis (default minimum savings `>= 120 s` and `>= 10%`, cooldown `>= 90 s`, freshness `<= 5 min`) to prevent oscillatory rerouting.

## LANE-STRESS, LANE-TIME & LANE-ROUTE

Remaining passage = surveyed width − parked envelope. Reject zones with missing safety data, width below the surveyed local requirement, access conflicts, absent approval, a closed arrival window or unavailable vehicle approaches. Stress averages traffic delay indicator (when reported), occupancy fraction, required-to-remaining passage and assigned-to-local-demand ratios. Reject additional intents at the local demand limit.

Temporal reservations use half-open intervals `[start, end)` with overlap condition `a.start < b.end && b.start < a.end`. Physical occupancy and future commitments are tracked separately without double-counting, and `OVERSTAY` holds physical occupancy until confirmed departure or operator reconciliation.

Unified ranking objective:

`J(i) = TrafficAwareDrivingTime(i) + 1.25 * WalkingTime(i) + 8 * AvailabilityRisk(i) + 5 * RoadStress(i) + 4 * DataUncertainty(i) + 5 * TemporalConflictRisk(i) + 2 * IncomingDemandPressure(i) + 2 * NormalizedFee(i)`

Traffic delay is already included inside `TrafficAwareDrivingTime(i)` when live traffic is enabled and is never double-counted as an extra additive travel-time term. Tie-breaking is deterministic by cost then lexicographical zone ID.

## Invariants

Bounded counts and scores; no automatic recommendation without documented local constraints; at most one active intent and one open session per user in each environment; reassignment replaces an old token atomically; repeating an operation cannot produce a second event. Zero capacity, invalid non-finite route values, and missing route inputs yield no recommendation. The forecast is capped at 120 minutes, while route arrival time remains the provider ETA.
