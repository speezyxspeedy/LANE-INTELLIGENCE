# Seeded benchmark reports

Run `npm run benchmark -- 42 5` from the repository root. Reports use successive seeds 42–46, five synthetic zone configurations per cohort, and shared random inputs for each strategy. Hardware and JavaScript runtime affect recorded timings.

Complete LANE and FCFS both recorded zero over-allocation in these trials. LANE averaged 50.2 successful attempts at 100 drivers, compared with 53.6 for FCFS. At 1,000 drivers, the burst greatly exceeded the modeled supply. The results illustrate the value of explicit demand accounting and the cost of conservative eligibility. They do not establish that the full model dominates simpler strategies.

Failed and unassigned drivers contribute a hypothetical retry penalty. They do not retry in the current model. The traffic proxy and hidden arrivals are synthetic. Prediction MAE is evaluated only for assigned arrivals with a forecast and is subject to selection effects. Batch results freeze the initial conditions and use up to 100 drivers per report.

Run `npx tsx simulator/benchmarks/tune.ts` to regenerate the weight sensitivity comparison. Seeds 101–105 are separate from the main benchmark. The table records trade-offs across coefficient profiles and keeps the balanced starting weights in the application pending field calibration.
