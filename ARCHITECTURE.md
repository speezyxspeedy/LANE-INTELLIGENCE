# Architecture

The React PWA uses Express REST for authenticated operations and listens to sanitized Firestore change documents when Firebase is configured. The in-memory sandbox refreshes every 3.5 seconds. Firebase stores operational data per environment. Google Routes supplies route durations and geometry. Google Maps JS supplies the map, traffic and Places suggestions. The fallback basemap uses OpenStreetMap.

## Storage

Live collections sit at the database root. Sandbox records live under environments/sandbox. TypeScript types describe storage, and Zod validates writes at the API boundary.

| Collection | Main contents |
|---|---|
| users | Auth UID and active pointers |
| parkingZones | Restrictions, polygon, survey snapshot, estimate, evidence and flow samples |
| parkingZoneUpdates | Sanitized approval and change signal |
| parkingSessions | Owner, private saved point, start and end times |
| parkingIntents | Owner, zone, ETA, expiry and lifecycle status |
| occupancyEvents | Stable session event ID, timestamp, revision order and kind |
| occupancyObservations | Physical counts and pre-survey estimated value |
| roadSegments | Surveyed local identifiers, width and direction |
| parkingReports | Private submitter, report, proximity indicator and review status |
| parkingForecasts | Anonymous zone forecast, capacity and arrival time for comparison with nearby surveys |
| verificationRecords | Zone verification history and notes |
| algorithmConfigurations | Equivalent-minute weights and sandbox setup |
| auditLogs | Timestamp, action, actor and optional zone |
| operationKeys | Hashed user/request key and saved response |

Firestore single-field indexes serve zone ID and user ID lookups and the approval filter. Only sanitized change documents are readable through the Firebase client SDK. Express makes all writes using Firebase Admin. Session coordinates are owner-scoped and omitted from admin projections. Reports retain the proximity result instead of the raw device fix.

## Transactions and retention

Allocation re-reads candidate documents, active tokens and the user's record. Every allocation touches the chosen zone record to serialize concurrent decisions. Check-in and checkout update the session, intent/user pointers and occupancy atomically. Repeating an operation key returns the original result. Reconciliation replays events newer than the latest survey and marks elapsed tokens expired. Allocation already excludes elapsed tokens.

Set a retention schedule before collecting public data. Suggested starting periods are 30 days after completion for private session coordinates, reports and operation outcomes, and 90 days for audit logs. Preserve active state and events newer than the current survey. The pilot does not implement automatic purging. Schedule paginated reconciliation and retention jobs before increasing operational volume.
