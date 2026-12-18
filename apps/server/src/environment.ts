import { z } from 'zod';

const flags = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LANE_DEMO_ONLY: z.enum(['0', '1']).optional(),
  LANE_LOCAL_ADMIN: z.enum(['0', '1']).optional(),
  LANE_MAINTENANCE_TOKEN: z.string().min(32).optional(),
  LANE_DAILY_API_QUOTA: z.coerce.number().int().min(1).max(10_000).default(100),
  LANE_MAX_ROUTE_CANDIDATES: z.coerce.number().int().min(1).max(5).default(3),
  LANE_ROUTES_SANDBOX_ONLY: z.enum(['0', '1']).optional(),
  SERVE_WEB: z.enum(['0', '1']).optional(),
});

export type ParsedServiceAccount = {
  project_id?: string;
  client_email?: string;
  private_key?: string;
};

function parseServiceAccount(raw?: string): ParsedServiceAccount | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const decoded = trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
  const parsed = JSON.parse(decoded) as ParsedServiceAccount;
  if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must contain project_id, client_email, and private_key.');
  }
  return parsed;
}

export function readEnvironment(input: NodeJS.ProcessEnv) {
  const config = flags.parse(input);
  const production = config.NODE_ENV === 'production';
  const serviceAccount = parseServiceAccount(input.FIREBASE_SERVICE_ACCOUNT_JSON);
  const projectId = input.FIREBASE_PROJECT_ID || input.GOOGLE_CLOUD_PROJECT || serviceAccount?.project_id;
  const googleKey = input.GOOGLE_ROUTES_API_KEY?.trim() || undefined;
  const browserMapKey = input.VITE_GOOGLE_MAPS_BROWSER_KEY?.trim() || undefined;
  const missing = [...(!projectId ? ['FIREBASE_PROJECT_ID'] : []), ...(!googleKey ? ['GOOGLE_ROUTES_API_KEY'] : [])];
  const origins = input.ALLOWED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean) ?? [];
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || (production && (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new Error('ALLOWED_ORIGINS must contain exact origins, using HTTPS in production.');
    }
  }
  if (production && (input.FIRESTORE_EMULATOR_HOST || input.FIREBASE_AUTH_EMULATOR_HOST)) {
    throw new Error('Firebase emulators must be disabled in production.');
  }
  const demoOnly = config.LANE_DEMO_ONLY === '1';
  if (production && !demoOnly && missing.length) throw new Error('Live deployment requires ' + missing.join(', ') + '.');
  const googleMapsBrowser = Boolean(browserMapKey);
  const firebaseClient = Boolean(input.VITE_FIREBASE_API_KEY && input.VITE_FIREBASE_PROJECT_ID);
  const routesSandboxOnly = config.LANE_ROUTES_SANDBOX_ONLY === '1';

  return {
    port: config.PORT,
    production,
    projectId,
    serviceAccount,
    googleKey,
    dailyQuota: config.LANE_DAILY_API_QUOTA,
    maxRouteCandidates: config.LANE_MAX_ROUTE_CANDIDATES,
    routesSandboxOnly,
    origins,
    serveWeb: config.SERVE_WEB !== '0',
    maintenanceToken: config.LANE_MAINTENANCE_TOKEN,
    localAdmin: !production && config.LANE_LOCAL_ADMIN === '1',
    demoOnly,
    missingLiveConfig: demoOnly ? [...missing, 'LANE_DEMO_ONLY=0'] : missing,
    providers: {
      firebaseAuth: Boolean(projectId) && (firebaseClient || !production),
      firestore: Boolean(projectId),
      googleRoutes: Boolean(googleKey) && !routesSandboxOnly,
      googleMapsBrowser,
      placesApi: Boolean(googleMapsBrowser || (googleKey && !routesSandboxOnly)),
      trafficLayer: googleMapsBrowser,
      fcm: Boolean(projectId && input.VITE_FIREBASE_VAPID_KEY),
    },
  };
}
