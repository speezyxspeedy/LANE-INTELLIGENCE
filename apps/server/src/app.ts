import express, { type Request, type Response } from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { RouteProvider, HttpError } from './routes';
import { ParkingService } from './service';
import type { DailyQuotaLimiter } from './quota';
import type { Reservation } from './bookings';
import * as schema from './schema';

export type Identity = { uid: string; admin: boolean; anonymous?: boolean };
export type ProviderStatus = {
  firebaseAuth: boolean;
  firestore: boolean;
  googleRoutes: boolean;
  googleMapsBrowser: boolean;
  placesApi: boolean;
  trafficLayer?: boolean;
  fcm: boolean;
};
export type AppOptions = {
  live?: ParkingService;
  sandbox?: ParkingService;
  allowedOrigins?: string[];
  verify?: (token: string) => Promise<Identity>;
  allowLocalSandboxAuth?: boolean;
  sandboxAdmin?: boolean;
  missingLiveConfig?: string[];
  maintenanceToken?: string;
  providers?: ProviderStatus;
  quota?: DailyQuotaLimiter;
  checkDatabase?: () => Promise<boolean>;
};

const environment = z.enum(['sandbox', 'live']);
const pathId = (request: Request) => schema.id.parse(request.params.id);
const nav = z.object({
  origin: schema.point,
  destination: schema.point,
  travel: z.enum(['DRIVE', 'WALK']),
  routingPreference: schema.routingPreference.optional(),
  routeMode: schema.routeMode.optional(),
});
const defaultProfileValue: z.infer<typeof schema.profile> = {
  name: '',
  vehicle: 'car',
  reminders: true,
  trackLocation: false,
  voice: false,
  language: 'en',
  privacy: { saveSearchHistory: true, foregroundOnlyAck: true },
  saved: [],
};

export function createApp(options: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

  app.use((_request, response, next) => {
    response.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Request-Id': randomUUID(),
    });
    next();
  });

  app.use((request, response, next) => {
    const origin = request.get('Origin');
    if (origin && options.allowedOrigins?.includes(origin)) {
      response.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Lane-Demo, X-Lane-Mode',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS',
      });
      response.vary('Origin');
      if (request.method === 'OPTIONS') { response.sendStatus(204); return; }
    }
    next();
  });

  const limiter = new Map<string, { start: number; count: number }>();
  app.use('/api', (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const now = Date.now();
    if (limiter.size > 3000) for (const [key, bucket] of limiter) if (now - bucket.start > 60_000) limiter.delete(key);
    const isRoute = /recommend|navigation|allocate|traffic\/analyze/.test(request.path);
    const isLive = request.path.startsWith('/live') || (!request.path.startsWith('/sandbox') && Boolean(options.live));
    const bucketKind = isRoute ? (isLive ? 'live-routes' : 'sandbox-routes') : 'other';
    const actor = request.get('X-Lane-Demo') ?? request.ip ?? 'unknown';
    const key = bucketKind + ':' + actor;
    let bucket = limiter.get(key);
    if (!bucket || now - bucket.start > 60_000) { bucket = { start: now, count: 0 }; limiter.set(key, bucket); }
    const limit = bucketKind === 'live-routes' ? 30 : bucketKind === 'sandbox-routes' ? 180 : 300;
    if (++bucket.count > limit) { next(new HttpError(429, 'Too many requests. Please retry in a minute.')); return; }
    next();
  });

  app.use(express.json({ limit: '128kb' }));

  const providers: ProviderStatus = options.providers ?? {
    firebaseAuth: Boolean(options.verify),
    firestore: Boolean(options.live),
    googleRoutes: Boolean(options.live || options.sandbox?.routes.hasGoogleKey),
    googleMapsBrowser: false,
    placesApi: false,
    trafficLayer: false,
    fcm: false,
  };
  const quotaSnapshot = () => options.quota?.status()
    ?? options.live?.routes.quota?.status()
    ?? options.sandbox?.routes.quota?.status()
    ?? null;

  app.get('/api/health', async (_request, response) => {
    let databaseConnected = true;
    if (options.checkDatabase) {
      try { databaseConnected = await options.checkDatabase(); } catch { databaseConnected = false; }
    }
    response.json({
      ok: databaseConnected,
      sandbox: !!options.sandbox,
      live: !!options.live,
      database: { connected: databaseConnected, kind: options.checkDatabase ? 'firestore' : 'memory' },
      providers,
      quota: quotaSnapshot(),
      liveRequirements: options.live ? [] : options.missingLiveConfig ?? ['FIREBASE_PROJECT_ID', 'GOOGLE_ROUTES_API_KEY'],
      timestamp: Date.now(),
    });
  });

  app.get('/api/config/status', (_request, response) => {
    response.json({
      sandbox: !!options.sandbox,
      live: !!options.live,
      defaultMode: options.live ? 'live' : 'sandbox',
      providers,
      quota: quotaSnapshot(),
      missingLiveConfig: options.live ? [] : options.missingLiveConfig ?? ['FIREBASE_PROJECT_ID', 'GOOGLE_ROUTES_API_KEY'],
      capabilities: {
        trafficAwareRouting: providers.googleRoutes,
        trafficLayer: Boolean(providers.trafficLayer ?? providers.googleMapsBrowser),
        placesAutocomplete: providers.placesApi,
        managedReservations: true,
        guestExploration: true,
        pushNotifications: providers.fcm,
      },
    });
  });

  app.get('/api/quota', (_request, response) => {
    response.json(quotaSnapshot() ?? { date: '', limit: 100, apis: {} });
  });

  const mode = (request: Request, response?: Response) => {
    if (request.params.mode !== undefined) {
      const parsed = environment.parse(request.params.mode);
      response?.set('X-Lane-Mode', parsed);
      return parsed;
    }
    const requested = request.get('X-Lane-Mode') ?? (typeof request.query.mode === 'string' ? request.query.mode : undefined);
    if (requested !== undefined) {
      const parsed = environment.parse(requested);
      response?.set('X-Lane-Mode', parsed);
      return parsed;
    }
    const fallback = options.live ? 'live' : (options.sandbox && options.allowLocalSandboxAuth) ? 'sandbox' : 'live';
    response?.set('X-Lane-Mode', fallback);
    return fallback;
  };

  const service = (request: Request, response?: Response) => {
    const selected = options[mode(request, response)];
    if (!selected) throw new HttpError(503, 'City parking is unavailable on this deployment. Open the sandbox to explore.');
    return selected;
  };

  async function identity(request: Request, admin = false) {
    const token = request.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
    let user: Identity | undefined;
    if (token && options.verify) {
      try { user = await options.verify(token); } catch { throw new HttpError(401, 'Your sign-in has expired.'); }
    } else if (mode(request) === 'sandbox' && options.allowLocalSandboxAuth) {
      const id = z.uuid().safeParse(request.get('X-Lane-Demo'));
      if (id.success) user = { uid: id.data, admin: options.sandboxAdmin === true };
    }
    if (!user) throw new HttpError(401, 'Sign in to continue.');
    if (admin && !user.admin) throw new HttpError(403, 'Administrator access is required.');
    return user;
  }

  async function account(request: Request) {
    const user = await identity(request);
    if (mode(request) === 'live' && user.anonymous) throw new HttpError(401, 'Sign in with email or Google to manage parking.');
    return user.uid;
  }

  const signal = (request: Request) => {
    const abort = new AbortController();
    request.res?.once('close', () => abort.abort());
    return abort.signal;
  };

  const prefixes = ['/api', '/api/:mode'] as const;
  for (const prefix of prefixes) {
    app.get(prefix + '/zones', async (request, response) => response.json(await service(request, response).zones()));
    app.get(prefix + '/parking/zones', async (request, response) => response.json(await service(request, response).zones()));
    app.get(prefix + '/zones/:id', async (request, response) => response.json(await service(request, response).zone(pathId(request))));
    app.get(prefix + '/parking/zones/:id', async (request, response) => response.json(await service(request, response).zone(pathId(request))));
    app.get(prefix + '/parking/community', async (request, response) => response.json(await service(request, response).communityReports()));

    app.get(prefix + '/state', async (request, response) => response.json(await service(request, response).state((await identity(request)).uid)));

    const handleRecommend = async (request: Request, response: Response) => {
      const input = schema.search.parse(request.body);
      response.json(await service(request, response).recommendations((await identity(request)).uid, input, signal(request)));
    };
    app.post(prefix + '/recommend', handleRecommend);
    app.post(prefix + '/parking/recommendations', handleRecommend);

    app.post(prefix + '/allocate', async (request, response) => {
      const { key, ...input } = schema.search.extend({ key: schema.requestKey, preferred: schema.id.optional(), replacing: schema.id.optional() }).parse(request.body);
      response.json(await service(request, response).allocate((await identity(request)).uid, key, input, signal(request)));
    });

    app.post(prefix + '/intents/:id', async (request, response) => {
      const { action } = z.object({ action: z.enum(['navigate', 'cancel']) }).parse(request.body);
      response.json(await service(request, response).intent((await identity(request)).uid, pathId(request), action));
    });

    app.post(prefix + '/check-in', async (request, response) => {
      const { key, ...input } = z.object({ key: schema.requestKey, intentId: schema.id, location: schema.location.optional() }).parse(request.body);
      response.json(await service(request, response).checkIn(await account(request), key, input));
    });
    app.post(prefix + '/check-out', async (request, response) => {
      const { key, sessionId } = z.object({ key: schema.requestKey, sessionId: schema.id }).parse(request.body);
      response.json(await service(request, response).checkOut(await account(request), key, sessionId));
    });

    app.post(prefix + '/sessions/check-in', async (request, response) => {
      const uid = await account(request);
      const parking = service(request, response);
      const body = z.object({
        key: schema.requestKey,
        bookingId: schema.id.optional(),
        intentId: schema.id.optional(),
        location: schema.location.optional(),
        notes: z.string().trim().max(280).optional(),
      }).refine(val => Boolean(val.bookingId || val.intentId), { message: 'Provide bookingId or intentId.' }).parse(request.body);
      if (body.bookingId) {
        response.json(await parking.bookings.action(uid, body.key, body.bookingId, 'arrive', { location: body.location, notes: body.notes }));
        return;
      }
      const existingBooking = await parking.store.get<Reservation>('parkingReservations', body.intentId!);
      if (existingBooking && existingBooking.userId === uid) {
        response.json(await parking.bookings.action(uid, body.key, body.intentId!, 'arrive', { location: body.location, notes: body.notes }));
        return;
      }
      response.json(await parking.checkIn(uid, body.key, { intentId: body.intentId!, location: body.location }));
    });

    app.get(prefix + '/sessions/active', async (request, response) => {
      const uid = await account(request);
      const parking = service(request, response);
      const [bookings, state] = await Promise.all([parking.bookings.mine(uid, 20), parking.state(uid)]);
      response.json({
        serverNow: bookings.serverNow,
        activeBookings: bookings.active,
        streetSession: state.session && !state.session.reservationId ? state.session : null,
        intent: state.intent,
      });
    });

    app.post(prefix + '/sessions/:id/check-out', async (request, response) => {
      const uid = await account(request);
      const id = pathId(request);
      const { key } = z.object({ key: schema.requestKey }).parse(request.body);
      const parking = service(request, response);
      const booking = await parking.store.get<Reservation>('parkingReservations', id);
      if (booking && booking.userId === uid) {
        response.json(await parking.bookings.action(uid, key, id, 'depart', {}));
        return;
      }
      response.json(await parking.checkOut(uid, key, id));
    });

    app.get(prefix + '/sessions/history', async (request, response) => {
      const uid = await account(request);
      const { limit, before } = z.object({
        limit: z.coerce.number().int().min(1).max(50).default(20),
        before: z.coerce.number().int().positive().optional(),
      }).parse(request.query);
      const parking = service(request, response);
      const [bookings, state] = await Promise.all([parking.bookings.mine(uid, limit, before), parking.state(uid)]);
      response.json({
        serverNow: bookings.serverNow,
        bookings: bookings.history,
        streetSessions: state.history.filter(item => !item.reservationId),
        next: bookings.next,
      });
    });

    app.post(prefix + '/reports', async (request, response) => {
      const input = z.object({
        zoneId: schema.id.optional(),
        kind: z.enum(['occupancy', 'blocked', 'potential_parking']),
        occupied: z.number().int().nonnegative().max(500).optional(),
        note: z.string().trim().max(500),
        location: schema.location.optional(),
        point: schema.point.optional(),
        suggestedName: z.string().trim().min(2).max(100).optional(),
        suggestedCapacity: z.number().int().min(1).max(500).optional(),
      }).parse(request.body);
      response.status(201).json(await service(request, response).report((await identity(request)).uid, input));
    });

    const handleNavigation = async (request: Request, response: Response) => {
      const input = nav.parse(request.body);
      await identity(request);
      response.json(await service(request, response).navigation(input.origin, input.destination, input.travel, signal(request), input.routingPreference, input.routeMode));
    };
    app.post(prefix + '/navigation', handleNavigation);
    app.post(prefix + '/navigation/route', handleNavigation);

    app.post(prefix + '/traffic/analyze', async (request, response) => {
      const input = schema.trafficAnalyze.parse(request.body);
      await identity(request);
      response.json(await service(request, response).analyzeTraffic(input, signal(request)));
    });

    const handleMineBookings = async (request: Request, response: Response) => {
      const { limit, before } = z.object({
        limit: z.coerce.number().int().min(1).max(50).default(20),
        before: z.coerce.number().int().positive().optional(),
      }).parse(request.query);
      response.json(await service(request, response).bookings.mine(await account(request), limit, before));
    };
    app.get(prefix + '/bookings', handleMineBookings);
    app.get(prefix + '/bookings/me', handleMineBookings);

    app.post(prefix + '/booking-quote', async (request, response) => {
      response.json(await service(request, response).bookings.quote(schema.booking.parse(request.body)));
    });

    const handleHold = async (request: Request, response: Response) => {
      const { key, ...input } = schema.booking.extend({ key: schema.requestKey }).parse(request.body);
      response.status(201).json(await service(request, response).bookings.hold(await account(request), key, input));
    };
    app.post(prefix + '/bookings', handleHold);
    app.post(prefix + '/bookings/hold', handleHold);

    app.post(prefix + '/bookings/confirm', async (request, response) => {
      const { key, bookingId, id } = z.object({
        key: schema.requestKey,
        bookingId: schema.id.optional(),
        id: schema.id.optional(),
      }).refine(val => Boolean(val.bookingId || val.id), { message: 'bookingId is required.' }).parse(request.body);
      response.json(await service(request, response).bookings.action(await account(request), key, (bookingId ?? id)!, 'confirm', {}));
    });

    app.post(prefix + '/bookings/:id', async (request, response) => {
      const { key, action, ...input } = schema.bookingAction.parse(request.body);
      if (action === 'extend' && !input.minutes) throw new HttpError(400, 'Choose an extension duration.');
      response.json(await service(request, response).bookings.action(await account(request), key, pathId(request), action, input));
    });

    app.post(prefix + '/bookings/:id/cancel', async (request, response) => {
      const { key } = z.object({ key: schema.requestKey }).parse(request.body);
      response.json(await service(request, response).bookings.action(await account(request), key, pathId(request), 'cancel', {}));
    });

    app.post(prefix + '/bookings/:id/extend', async (request, response) => {
      const { key, minutes } = z.object({ key: schema.requestKey, minutes: z.number().int().min(1).max(240) }).parse(request.body);
      response.json(await service(request, response).bookings.action(await account(request), key, pathId(request), 'extend', { minutes }));
    });

    app.get(prefix + '/profile', async (request, response) => {
      const id = await account(request);
      const saved = await service(request, response).store.get<{ id: string; profile: z.infer<typeof schema.profile> }>('userProfiles', id);
      response.json(saved?.profile ?? null);
    });

    app.put(prefix + '/profile', async (request, response) => {
      const id = await account(request);
      const result = schema.profile.parse(request.body);
      await service(request, response).store.atomic(async tx => tx.put('userProfiles', { id, profile: result }));
      response.json(result);
    });

    app.patch(prefix + '/profile', async (request, response) => {
      const id = await account(request);
      const patch = schema.profilePatch.parse(request.body);
      const updated = await service(request, response).store.atomic(async tx => {
        const existing = await tx.get<{ id: string; profile: z.infer<typeof schema.profile> }>('userProfiles', id);
        const merged = schema.profile.parse({
          ...defaultProfileValue,
          ...existing?.profile,
          ...patch,
          privacy: { ...defaultProfileValue.privacy, ...existing?.profile?.privacy, ...patch.privacy },
        });
        tx.put('userProfiles', { id, profile: merged });
        return merged;
      });
      response.json(updated);
    });
  }

  const adminPath = '/api/:mode';
  app.get(adminPath + '/admin', async (request, response) => {
    await identity(request, true);
    response.json(await service(request, response).dashboard());
  });
  app.get(adminPath + '/admin/inventory', async (request, response) => {
    await identity(request, true);
    response.json(await service(request, response).bookings.operatorOverview());
  });
  app.put(adminPath + '/admin/inventory', async (request, response) => {
    response.json(await service(request, response).bookings.policy((await identity(request, true)).uid, schema.policy.parse(request.body)));
  });
  app.put(adminPath + '/admin/slots', async (request, response) => {
    response.json(await service(request, response).bookings.slot((await identity(request, true)).uid, schema.slot.parse(request.body)));
  });
  app.post(adminPath + '/admin/bookings/:id', async (request, response) => {
    const { key, action } = z.object({ key: schema.requestKey, action: z.enum(['verify-arrival', 'verify-departure', 'cancel']) }).parse(request.body);
    response.json(await service(request, response).bookings.action((await identity(request, true)).uid, key, pathId(request), action, {}, true));
  });
  app.put(adminPath + '/admin/zones', async (request, response) => {
    const input = schema.zoneSchema.parse(request.body);
    response.json(await service(request, response).saveZone((await identity(request, true)).uid, input));
  });
  app.post(adminPath + '/admin/survey', async (request, response) => {
    const { zoneId, occupied, at, history, groundTruth } = z.object({ zoneId: schema.id, occupied: z.number().int().nonnegative(),
      at: z.number().int().positive(), history: schema.rates.optional(), groundTruth: z.boolean().optional() }).parse(request.body);
    response.json(await service(request, response).survey((await identity(request, true)).uid, zoneId, occupied, at, history, groundTruth));
  });
  app.post(adminPath + '/admin/reports/:id', async (request, response) => {
    const { status } = z.object({ status: z.enum(['reviewed', 'dismissed']) }).parse(request.body);
    response.json(await service(request, response).review((await identity(request, true)).uid, pathId(request), status));
  });
  app.put(adminPath + '/admin/weights', async (request, response) => {
    response.json(await service(request, response).setWeights((await identity(request, true)).uid, schema.weightsSchema.parse(request.body)));
  });
  app.post(adminPath + '/admin/reconcile', async (request, response) => {
    const uid = (await identity(request, true)).uid;
    const parking = service(request, response);
    const [reconciled, bookings] = await Promise.all([parking.reconcile(uid), parking.bookings.reconcile()]);
    response.json({ ...reconciled, bookings });
  });

  app.post('/api/maintenance/reconcile', async (request, response) => {
    const { maintenanceToken } = options;
    const provided = Buffer.from(request.get('Authorization') ?? '');
    const expected = Buffer.from('Bearer ' + (maintenanceToken ?? ''));
    if (!maintenanceToken || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new HttpError(404, 'Endpoint was not found.');
    }
    await Promise.all([options.live, options.sandbox].flatMap(parking => parking
      ? [parking.reconcile('system'), parking.bookings.reconcile()] : []));
    response.json({ ok: true });
  });

  app.use('/api', (_request, response) => response.status(404).json({ message: 'Endpoint was not found.' }));
  app.use((error: unknown, _request: Request, response: Response, next: express.NextFunction) => {
    if (response.headersSent) { next(error); return; }
    if (error instanceof HttpError) { response.status(error.status).json({ message: error.message }); return; }
    if (error instanceof z.ZodError) { response.status(400).json({ message: error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('; ') }); return; }
    const status = (error as { status?: number })?.status;
    if (status === 400 || status === 413) { response.status(status).json({ message: 'Invalid request body.' }); return; }
    console.error('LANE error', { requestId: response.get('X-Request-Id'), method: _request.method,
      route: _request.route?.path, type: error instanceof Error ? error.name : 'Unknown error' });
    response.status(500).json({ message: 'The parking service could not complete this request.' });
  });
  return app;
}

export { RouteProvider };
