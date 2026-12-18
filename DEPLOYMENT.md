# Free-Tier HTTPS Deployment (₹0 Budget)

LANE deploys with zero paid infrastructure using:

- **Frontend, Auth & Database**: Firebase Hosting, Firebase Authentication & Cloud Firestore (**Spark free plan**)
- **Backend API**: **Render Free Web Service** (`render.yaml`, bound to `0.0.0.0:$PORT`, health check `/api/health`)
- **Maps & Routing**: Google Maps Demo Key with strict `100`/day per-API quota limits
- **CI/CD**: GitHub Actions (`.github/workflows/deploy.yml`) + Render GitHub auto-deploy on `main`

## 1. Firebase Setup (Spark Plan — No Billing Required)
1. Create or open a Firebase project on the Spark plan.
2. Enable **Authentication** sign-in providers: Anonymous (guest exploration), Email/Password, and Google.
3. Add your Firebase Hosting domains (`PROJECT_ID.web.app`, `PROJECT_ID.firebaseapp.com`) to **Authentication → Settings → Authorized domains**.
4. Provision a **Cloud Firestore** database (Native mode, `asia-south1`).
5. Register a Firebase Web App to obtain `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID`.
6. Generate a Firebase Admin SDK JSON key for backend verification & CI/CD (never commit JSON keys to Git).

## 2. Backend Setup (Render Free Web Service)
Deploy via [render.yaml](render.yaml) on Render connected to `speezyxspeedy/LANE-INTELLIGENCE` (`main` branch):
- **Plan**: `free` (`NODE_ENV=production`, `TRUST_PROXY=1`, `SERVE_WEB=0`)
- **Build Command**: `npm ci --include=dev`
- **Start Command**: `npm run server`
- **Health Check Path**: `/api/health`
- **Required Render Environment Variables**:
  - `FIREBASE_PROJECT_ID`
  - `FIREBASE_SERVICE_ACCOUNT_JSON` (contents of your Admin SDK service account JSON)
  - `GOOGLE_ROUTES_API_KEY`
  - `ALLOWED_ORIGINS` = `https://PROJECT_ID.web.app,https://PROJECT_ID.firebaseapp.com`

## 3. Frontend & CI/CD (GitHub Actions → Firebase Hosting)
Configure the following GitHub Actions **Secrets** in repository settings:
- `VITE_API_ORIGIN` (HTTPS Render service URL, e.g. `https://lane-intelligence-api.onrender.com`, no trailing slash)
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`
- `VITE_GOOGLE_MAPS_BROWSER_KEY`
- `FIREBASE_PROJECT_ID`
- `FIREBASE_SERVICE_ACCOUNT` (Admin / Firebase Deployer service account JSON)

Pushing to `main` runs `typecheck`, `lint`, `npm test`, and `npm run build`; only passing builds deploy Hosting, `firebase/firestore.rules`, and `firebase/firestore.indexes.json`.
