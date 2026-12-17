# HTTPS deployment

Provision a Firebase project, Firestore database and Firebase web app. Enable Anonymous Authentication for guests and Google sign-in for operators. Add the Hosting domain to Firebase Auth authorized domains. Assign the admin claim only to designated operators.

Enable Maps JavaScript API, Places API (New) and Routes API. Restrict the browser key to approved HTTPS referrers and browser APIs. Store the Routes key in Secret Manager and restrict it to the Routes API. [Google Routes setup](https://developers.google.com/maps/documentation/routes/get-api-key)

1. Configure VITE_FIREBASE_* and VITE_GOOGLE_MAPS_BROWSER_KEY before building with `npm ci` and `npm run build`. Set VITE_API_ORIGIN when using a backend on a separate origin.
2. Build and deploy the Dockerfile to Cloud Run as lane-api in asia-south1, as configured in firebase.json. Give its runtime service account Firestore read/write access. Set FIREBASE_PROJECT_ID, GOOGLE_ROUTES_API_KEY and TRUST_PROXY=1 for Cloud Run. Public Hosting requests reach the service, and the API verifies Firebase tokens for parking operations. If using another Node host, remove the Cloud Run rewrite and set exact ALLOWED_ORIGINS.
3. Run `firebase deploy --only hosting,firestore:rules,firestore:indexes --project YOUR_PROJECT_ID`. Use the HTTPS address Firebase prints.
4. Verify /api/health, /demo, /lab and /live. Open two browsers for the parking synchronization test. Configure Cloud Run error alerts, provider quotas and spend alerts.

For a sandbox-only deploy set LANE_DEMO_ONLY=1. Use Firebase for persistence across instances or a single instance for a temporary in-memory demonstration.

## Billing

Firebase Hosting, Auth and Firestore have no-cost usage limits. The Cloud Run deployment uses a linked Cloud Billing account, which upgrades Firebase to Blaze. Cloud Run, logs, storage and network use may incur charges. [Firebase pricing](https://firebase.google.com/pricing) · [Hosting with serverless backends](https://firebase.google.com/docs/hosting/serverless-overview)

Google Maps Platform requires billing even within no-cost SKU allowances. Dynamic Maps, Places, walking routes and traffic-aware driving requests can bill separately. India pricing depends on account eligibility. The API caps recommendation lookups at five candidate pairs. Set Maps quotas for the expected demo traffic. [Google Maps pricing](https://developers.google.com/maps/billing-and-pricing/pricing) · [Routes pricing](https://developers.google.com/maps/documentation/routes/usage-and-billing)

A public deployment URL remains pending.
