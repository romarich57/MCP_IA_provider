import { randomBytes, timingSafeEqual } from 'node:crypto';

const BOOTSTRAP_TTL_MS = 60_000;
const SESSION_TTL_MS = 12 * 3_600_000;

export interface DashboardSession {
  csrf: string;
  expiresAt: number;
}

export function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Jeton d'ouverture à usage unique, échangé contre une session : l'adresse affichée ne sert plus à rien ensuite. */
export class DashboardAuth {
  private readonly bootstraps = new Map<string, number>();
  private readonly sessions = new Map<string, DashboardSession>();

  createBootstrap(): string {
    const token = randomBytes(32).toString('base64url');
    this.bootstraps.set(token, Date.now() + BOOTSTRAP_TTL_MS);
    return token;
  }

  redeem(token: string): string | null {
    const expiresAt = this.bootstraps.get(token);
    this.bootstraps.delete(token);
    if (!expiresAt || expiresAt < Date.now()) return null;
    for (const [id, session] of this.sessions) if (session.expiresAt < Date.now()) this.sessions.delete(id);
    const id = randomBytes(32).toString('base64url');
    this.sessions.set(id, { csrf: randomBytes(24).toString('base64url'), expiresAt: Date.now() + SESSION_TTL_MS });
    return id;
  }

  session(id: string | undefined): DashboardSession | null {
    const session = id ? this.sessions.get(id) : undefined;
    return session && session.expiresAt > Date.now() ? session : null;
  }
}
