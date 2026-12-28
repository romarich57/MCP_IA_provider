import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import type { Services } from '../../bootstrap/services.ts';
import type { ApiDispatcher, Caller } from '../api/dispatcher.ts';
import { isApiMethod } from '../api/schemas.ts';
import { DashboardAuth, sameSecret } from './auth.ts';
import { handleMcpRequest } from './mcp-http.ts';
import { streamEvents } from './sse.ts';

const STATIC_DIR = new URL('../dashboard/', import.meta.url);
const COOKIE = 'orchestrator_session';
const MAX_BODY = 1024 * 1024;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STATUS: Partial<Record<AppError['code'], 400 | 403 | 404 | 409>> = {
  NOT_FOUND: 404,
  PERMISSION_DENIED: 403,
  APPROVAL_REQUIRED: 403,
  CONFLICT: 409,
  INVALID_STATE: 409,
};

export interface HttpOptions {
  services: Services;
  dispatcher: ApiDispatcher;
  token: string;
  /** Connu seulement après l'ouverture du port. */
  port: () => number;
  onShutdown: () => void;
}

export function createHttpApp({ services, dispatcher, token, port, onShutdown }: HttpOptions): Hono {
  const app = new Hono();
  const auth = new DashboardAuth();
  const origins = (): string[] => [`http://127.0.0.1:${port()}`, `http://localhost:${port()}`];

  app.use(securityHeaders());
  // Un site distant qui ferait pointer son nom vers 127.0.0.1 garderait son propre Host.
  app.use(async (c, next) => {
    if (!origins().includes(`http://${c.req.header('host') ?? ''}`)) return c.text('Host refusé', 403);
    const origin = c.req.header('origin');
    if (origin && !origins().includes(origin)) return c.text('Origin refusé', 403);
    return next();
  });
  app.use(
    bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: { code: 'LIMIT_EXCEEDED', message: 'Requête trop grosse' } }, 413) }),
  );

  const bearer: MiddlewareHandler = async (c, next) => {
    const [scheme, value = ''] = (c.req.header('authorization') ?? '').split(' ');
    if (scheme !== 'Bearer' || !sameSecret(value, token))
      return c.json({ error: { code: 'PERMISSION_DENIED', message: 'Jeton invalide' } }, 401);
    return next();
  };
  const call = async (c: Context, caller: Caller): Promise<Response> => {
    const method = c.req.param('method') ?? '';
    try {
      if (!isApiMethod(method)) throw new AppError('NOT_FOUND', `Méthode inconnue : ${method}`);
      const input = (await c.req.json().catch(() => ({}))) as unknown;
      return c.json({ result: (await dispatcher.call(method, input, { caller, signal: c.req.raw.signal })) ?? null });
    } catch (error) {
      if (error instanceof AppError)
        return c.json({ error: { code: error.code, message: error.message, details: error.details } }, STATUS[error.code] ?? 400);
      services.logger.error('Appel en échec', { method, error: errorMessage(error) });
      return c.json({ error: { code: 'DAEMON_ERROR', message: 'Erreur interne. Regarde le journal du daemon.' } }, 500);
    }
  };

  app.use('/ipc/*', bearer);
  app.post('/ipc/shutdown', (c) => {
    setTimeout(onShutdown, 50);
    return c.json({ result: true });
  });
  app.post('/ipc/dashboard', (c) => c.json({ result: { url: `http://127.0.0.1:${port()}/auth?token=${auth.createBootstrap()}` } }));
  app.post('/ipc/:method', (c) => call(c, 'host'));

  app.use('/mcp', bearer);
  app.all('/mcp', (c) =>
    services.settings.get().mcpHttp ? handleMcpRequest(c.req.raw, dispatcher) : c.text('MCP par HTTP désactivé dans les réglages', 404),
  );

  app.get('/auth', (c) => {
    const session = auth.redeem(c.req.query('token') ?? '');
    if (!session) return c.text('Lien expiré ou déjà utilisé. Relance « mcp-agent-orchestrator dashboard ».', 403);
    setCookie(c, COOKIE, session, { httpOnly: true, sameSite: 'Strict', path: '/' });
    return c.redirect('/');
  });

  app.use('/api/*', async (c: Context, next) => {
    const session = auth.session(getCookie(c, COOKIE));
    if (!session) return c.json({ error: { code: 'PERMISSION_DENIED', message: 'Session absente ou expirée' } }, 401);
    if (c.req.method !== 'GET') {
      if (!c.req.header('origin')) return c.json({ error: { code: 'PERMISSION_DENIED', message: 'Origin obligatoire' } }, 403);
      if (!sameSecret(c.req.header('x-csrf-token') ?? '', session.csrf))
        return c.json({ error: { code: 'PERMISSION_DENIED', message: 'Jeton CSRF invalide' } }, 403);
    }
    return next();
  });
  app.get('/api/session', (c) => c.json({ csrf: auth.session(getCookie(c, COOKIE))?.csrf, version: services.info.version }));
  app.get('/api/events', (c) => streamEvents(c, services));
  app.post('/api/:method', (c) => call(c, 'dashboard'));

  app.get('/', (c) => serveStatic(c, 'index.html'));
  app.get('/assets/:file', (c) => serveStatic(c, c.req.param('file')));
  return app;
}

function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    c.header('Cache-Control', 'no-store');
  };
}

async function serveStatic(c: Context, name: string): Promise<Response> {
  // Noms simples uniquement : aucun séparateur, donc aucune sortie du dossier.
  if (!/^[a-z][a-z-]*\.(html|js|css|svg)$/.test(name)) return c.text('Introuvable', 404);
  try {
    const body = await readFile(fileURLToPath(new URL(name, STATIC_DIR)));
    return c.body(new Uint8Array(body), 200, { 'Content-Type': TYPES[extname(name)] ?? 'application/octet-stream' });
  } catch {
    return c.text('Introuvable', 404);
  }
}
