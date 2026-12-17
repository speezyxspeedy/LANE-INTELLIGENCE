import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const envDir = fileURLToPath(new URL('../..', import.meta.url));

async function mountLocalApi(
  middlewares: { use: (handler: (req: { url?: string }, res: unknown, next: () => void) => void) => void },
  loader: (path: string) => Promise<Record<string, unknown>>,
  env: Record<string, string>,
) {
  const modules = new URL('../server/src/', import.meta.url);
  const load = (name: string) => loader(fileURLToPath(new URL(name + '.ts', modules)).replaceAll('\\', '/'));
  const [{ createApp, RouteProvider }, { ParkingService }, { MemoryStore }, { readEnvironment }, { DailyQuotaLimiter }] = await Promise.all([
    load('app'), load('service'), load('store'), load('environment'), load('quota'),
  ]) as [
    typeof import('../server/src/app'),
    typeof import('../server/src/service'),
    typeof import('../server/src/store'),
    typeof import('../server/src/environment'),
    typeof import('../server/src/quota'),
  ];
  const merged = { ...process.env, ...env };
  const config = readEnvironment(merged);
  const effectiveGoogleKey = config.routesSandboxOnly ? undefined : config.googleKey;
  const quota = new DailyQuotaLimiter(config.dailyQuota, resolve(envDir, '.lane-quota.json'));
  const provider = new RouteProvider(effectiveGoogleKey, fetch, Date.now, quota, Boolean(effectiveGoogleKey));
  const sandbox = new ParkingService(new MemoryStore(), provider, true, Date.now, config.maxRouteCandidates);
  await sandbox.seed();
  const app = createApp({
    sandbox,
    allowLocalSandboxAuth: true,
    sandboxAdmin: process.env.LANE_LOCAL_ADMIN === '1' || config.localAdmin,
    missingLiveConfig: config.missingLiveConfig,
    providers: config.providers,
    quota,
  });
  middlewares.use((request, response, next) => {
    if (request.url?.startsWith('/api/')) (app as unknown as (req: unknown, res: unknown) => void)(request, response);
    else next();
  });
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, envDir, '');
  if (command === 'build' && env.VITE_API_ORIGIN) {
    const url = new URL(env.VITE_API_ORIGIN);
    if (url.protocol !== 'https:' || url.origin !== env.VITE_API_ORIGIN || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('VITE_API_ORIGIN must be an HTTPS production origin, without a path or trailing slash.');
    }
  }
  if (command === 'build' && (env.VITE_FIREBASE_EMULATOR === '1'
      || Boolean(env.VITE_FIREBASE_API_KEY) !== Boolean(env.VITE_FIREBASE_PROJECT_ID))) {
    throw new Error('Use a complete Firebase client configuration and disable the emulator for production builds.');
  }
  return {
    root,
    envDir,
    plugins: [react(), tailwindcss(), {
      name: 'lane-local-api',
      async configureServer(server) {
        if (process.env.LANE_PROXY === '1') return;
        await mountLocalApi(server.middlewares, name => server.ssrLoadModule(name), env);
      },
      async configurePreviewServer(server) {
        if (process.env.LANE_PROXY === '1') return;
        const { tsImport } = await import('tsx/esm/api');
        await mountLocalApi(server.middlewares, name => tsImport(name, import.meta.url), env);
      },
    }],
    ssr: { noExternal: ['@lane/core', '@lane/simulator'] },
    optimizeDeps: {
      include: ['three', '@react-three/fiber', '@react-three/drei', 'gsap', 'framer-motion'],
    },
    server: { host: '0.0.0.0', proxy: process.env.LANE_PROXY === '1' ? { '/api': 'http://localhost:8787' } : undefined },
    build: {
      chunkSizeWarningLimit: 750,
      rollupOptions: {
        output: {
          manualChunks: {
            three: ['three', '@react-three/fiber', '@react-three/drei'],
            motion: ['gsap', 'framer-motion'],
          },
        },
      },
    },
  };
});
