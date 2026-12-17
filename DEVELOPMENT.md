# Development

Use Node.js 22 or later. Vite starts an in-memory sandbox that resets when the process restarts. To use the admin interface in a local PowerShell session, run `$env:LANE_LOCAL_ADMIN='1'; npm run dev`. This grants local sandbox identities admin access. Production startup ignores it.

## Standalone API

Copy .env.example to .env, configure backend values and run `npm run server`. In a second PowerShell terminal run `$env:LANE_PROXY='1'; npm run dev`. Vite forwards API traffic to port 8787.

## Firebase Emulator Suite

With Firebase CLI and a supported Java runtime installed, start the emulators.

```sh
firebase emulators:start --only auth,firestore --project demo-lane
```

Set FIREBASE_PROJECT_ID=demo-lane, FIRESTORE_EMULATOR_HOST=127.0.0.1:8080, FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099, VITE_FIREBASE_PROJECT_ID=demo-lane, VITE_FIREBASE_API_KEY=demo-key and VITE_FIREBASE_EMULATOR=1 in .env. Launch the backend and proxy as above. Grant admin to an authorized Firebase user with `npx tsx --env-file=.env scripts/grant-admin.ts AUTH_UID` and refresh the client ID token.

Run `npm test` for core, memory-store and Routes contract tests. Run `npm run e2e` for the desktop and mobile browser scenarios. To include Auth and Firestore Emulator tests in PowerShell, run `$env:LANE_EMULATOR_TEST='1'; npm test` with the emulators running.
