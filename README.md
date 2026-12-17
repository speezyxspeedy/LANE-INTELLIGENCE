# LANE — Load-Aware Navigation Engine

**LANE** is an urban mobility, traffic-aware navigation, and time-based smart parking platform. Instead of sending every driver to the closest saturated curb, LANE scores arrival-time availability, driving delay, walking distance, side-lane congestion stress, and booking duration together—guiding drivers along calmer side lanes directly into open or reserved parking spots.

---

## Product Tour

### 1. Interactive 3D Experience & Urban Simulation (`/`)
LANE opens with a real-time WebGL 3D urban district built with Three.js and React Three Fiber, synchronized directly to `@lane/core` (`rank()`). Across a 25-second interactive loop, drivers can watch how congestion on a main corridor shifts recommendations toward a quieter side lane, follow turn-by-turn vehicle movement into an open bay (`10` spots -> `9` spots), and track a live 1-hour parking countdown.

![LANE Interactive 3D Hero](docs/screenshots/hero-3d-desktop.png)

Below the hero showcase, interactive scroll-driven sections let visitors test time-window bay allocation (`30 min`, `1 hour`, `2 hours`) and explore how main-road traffic delays balance against short walking distances.

![LANE Smart Parking & Route Comparison](docs/screenshots/story-sections-desktop.png)

---

### 2. Explore Parking — Desktop & Mobile
Clicking **Explore Parking** transitions directly into the live or sandbox map workspace:
- **Destination search** powered by Google Places (New) autocomplete with local landmark fallback.
- **Automatic current location** when browser permission is granted, plus a manual **Pick on map** option.
- **Top 3 best parking options** filtered by `All`, `Reservable`, `Nearby`, and `Open now`, each showing type (`Street`, `Lot`, `Garage`), live spot count, drive time, walk time, and a collapsible **"Why this parking?"** explanation.

| Desktop Workspace (`/explore`) | Mobile Map-First Sheet (`/demo`) |
|---|---|
| ![Explore Parking Desktop](docs/screenshots/explore-desktop.png) | ![Explore Parking Mobile](docs/screenshots/explore-mobile.png) |

---

### 3. Reservation, Navigation & Active Parking Timer (`/parking`)
For authorized managed garages and lots, LANE reserves capacity across half-open time intervals (`[startTime, endTime)`):
- **2-minute temporary holds** and **10-minute arrival grace periods** enforced server-side.
- **Circular countdown timer** anchored to server timestamps (survives refreshes and cross-device sync).
- One-tap **Extend parking**, **Find my car** walking directions back to the parked spot, and confirmed **End parking** departure reconciliation.

![Active Parking Circular Timer](docs/screenshots/active-parking.png)

---

### 4. LANE Intelligence Center (`/intelligence`)
An isolated simulation laboratory comparing baseline strategies (`Nearest-only`, `Shortest-time`, `FCFS`) against **LANE 1.0** and **LANE 3.0** across `10`, `100`, or `1,000` simulated drivers, configurable traffic intensity, random seeds, overstay rates, and CSV benchmark export.

![LANE Intelligence Center](docs/screenshots/intelligence-center.png)

---

## How the LANE Algorithm Works

The deterministic TypeScript core (`packages/lane-core`) evaluates parking candidates using eight modules without coupling to any map renderer:

| Module | Responsibility |
|---|---|
| **LANE-OCC** | Sensorless occupancy estimation anchored by field surveys and arrival/departure events |
| **LANE-PRED** | Arrival-time free space forecasting with Poisson/arrival-departure horizon modeling |
| **LANE-BAL** | Anti-herd vehicle allocation limiting competing platform drivers directed to one zone |
| **LANE-STRESS** | Side-lane congestion & minimum remaining road-passage protection |
| **LANE-TRUST** | Evidence freshness, verification count, and GPS reliability confidence scoring |
| **LANE-ROUTE** | Combined ranking objective across drive time, walk time, risk, stress, fee, and uncertainty |
| **LANE-TIME** | Half-open `[start, end)` slot/capacity interval scheduling with hold & overstay protection |
| **LANE-TRAFFIC** | Traffic-aware duration vs. static baseline analysis, speed intervals, and hysteresis rerouting |

Full mathematical equations and invariants are documented in [research/mathematical-model.md](research/mathematical-model.md).

---

## Quick Start (Runs Immediately Without Credentials)

By default, running LANE locally boots both the React frontend and Express API using an in-memory Nagpur sandbox (`data` + synthetic zones over a real map).

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite (for example `http://localhost:5173`).

---

## Optional Live Providers (Google Maps, Routes & Firebase)

Copy `.env.example` to `.env` to connect real map, traffic, auth, and persistent database services:

| Variable | Side | Purpose |
|---|---|---|
| `VITE_GOOGLE_MAPS_BROWSER_KEY` | Browser | Enables interactive Google Maps JS basemap, `TrafficLayer`, and Places (New) autocomplete |
| `GOOGLE_ROUTES_API_KEY` | Server | Enables Google Compute Routes (`DRIVE` / `WALK`, `TRAFFIC_AWARE`, `TRAFFIC_ON_POLYLINE`) with automatic daily quota protection (`LANE_DAILY_API_QUOTA`) |
| `FIREBASE_PROJECT_ID`, `GOOGLE_APPLICATION_CREDENTIALS` | Server | Enables persistent Firestore inventory, atomic reservations, and Firebase Auth token verification |
| `VITE_FIREBASE_*` | Browser | Enables Google Sign-In, Email/Password login, and real-time listener synchronization |

> When optional credentials are absent, LANE keeps supported features usable independently and switches unavailable providers cleanly to clearly labeled baselines.

---

## Application Routes

| Route | Purpose |
|---|---|
| `/` | Interactive 3D product hero and scroll storytelling experience |
| `/explore` | Primary consumer parking explorer (uses Live when configured, Sandbox otherwise) |
| `/demo` | Interactive Nagpur sandbox parking & booking flow |
| `/live` | Live city parking workspace (requires configured backend providers) |
| `/navigate` | Active turn-by-turn route guidance and traffic condition view |
| `/parking` | Active bookings, circular countdown timer, extend & end parking |
| `/activity` | Completed reservations and street parking history |
| `/profile` | Account sign-in, vehicle defaults, Home/Work places, reminders & English / Hindi / Marathi localization |
| `/operations` | Operator & administrator portal (inventory editor, zone verification, field surveys, audit logs) |
| `/intelligence` | Seeded multi-agent traffic & parking algorithm benchmark laboratory |
| `/about` | Platform architecture and algorithm summary |

---

## Key Backend API Endpoints

All endpoints are served under `/api` and `/api/:mode` (`sandbox` or `live`):

| Endpoint | Method | Description |
|---|---|---|
| `/api/health`, `/api/config/status` | `GET` | Service readiness, database health, provider flags, and daily API quota status |
| `/api/:mode/parking/zones` | `GET` | Parking zones with occupancy, passage safety, and reservation policy |
| `/api/:mode/parking/recommendations` | `POST` | Runs `@lane/core` multi-objective parking ranking with drive/walk routing |
| `/api/:mode/traffic/analyze` | `POST` | Evaluates traffic delay, congestion intervals, and route-switch hysteresis |
| `/api/:mode/navigation/route` | `POST` | Fetches driving or walking route polylines and maneuver instructions |
| `/api/:mode/bookings/hold` | `POST` | Atomically holds managed slot/capacity inventory across `[start, end)` |
| `/api/:mode/bookings/confirm` | `POST` | Confirms an active hold into an authorized reservation |
| `/api/:mode/bookings/me` | `GET` | Lists the signed-in user's active and historical bookings |
| `/api/:mode/bookings/:id/extend`, `/cancel` | `POST` | Extends an active reservation or releases unparked capacity |
| `/api/:mode/sessions/check-in`, `/check-out` | `POST` | Records physical arrival and confirmed departure |
| `/api/:mode/profile` | `GET`, `PATCH` | Reads and persists user vehicle, language, and saved destination preferences |

---

## Repository Structure

```text
.
├── apps/
│   ├── server/          # Express API, Firestore/Memory stores, quota limiter, Google Routes proxy
│   └── web/             # Vite + React 19 UI, Google Maps/Leaflet map, LocationEngine, Three.js 3D scene
├── packages/
│   └── lane-core/       # Deterministic, zero-dependency LANE algorithm & temporal reservation core
├── simulator/           # Seeded Nagpur multi-driver benchmark & scenarios
├── tests/
│   ├── integration/     # API, booking concurrency, LocationEngine, simulator, and 3D scene tests
│   └── e2e/             # Desktop Chrome & Mobile Pixel 7 Playwright end-to-end specs
├── docs/screenshots/    # UI screenshots displayed in this README
└── research/            # Mathematical model, field survey template, literature review & limitations
```

---

## Verification & Testing

Run the full quality suite:

```sh
npm run typecheck          # TypeScript strict check across all packages
npm test                   # Unit & integration tests (Vitest)
npm run build              # Production Vite frontend build
npx playwright install chromium
npm run e2e                # Desktop + Mobile Pixel 7 Playwright end-to-end suite
npm run benchmark -- 42 5  # Deterministic multi-driver algorithm benchmark CLI
```

---

## Further Documentation

- [Architecture & Data Handling](ARCHITECTURE.md)
- [Development Setup & Firebase Emulators](DEVELOPMENT.md)
- [HTTPS Production Deployment & Security Rules](DEPLOYMENT.md)
- [Mathematical Specification](research/mathematical-model.md)
- [Benchmark Reports](simulator/reports/README.md)
- [Known Limitations](research/limitations.md)
