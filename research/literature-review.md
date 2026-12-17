# Literature review

[Geng and Cassandras, New “Smart Parking” System Based on Resource Allocation and Reservations (2013)](https://people.bu.edu/cgc/Published/TITSprint_09_13.pdf) optimize the allocation of reservable inventory. LANE models public curb inventory under partial observation and uses expiring demand signals.

[Pillac et al., A review of dynamic vehicle routing problems (2013)](https://doi.org/10.1016/j.ejor.2012.08.015) classify problems by how information evolves and how it becomes available. Requests, surveys, cancellations and arrival events all change LANE's state.

[A Real-Time Parking Prediction System for Smart Cities (2015)](https://doi.org/10.1080/15472450.2015.1037955) studies short-term availability in urban regions. LANE uses a transparent sparse-data forecast and evaluates absolute error at arrival.

[Shoup, Cruising for parking (2006)](https://doi.org/10.1016/j.tranpol.2006.05.005) examines the congestion implications of searching for curb space. LANE makes local access and passage width hard constraints, then prices residual stress in equivalent minutes.

The research hypothesis is that ETA-conditioned demand accounting improves distribution under bursty arrivals while explicit evidence quality limits reliance on stale reports. Field validation is required.
