import { fill, h } from './dom.ts';

export interface ApiError extends Error {
  code: string;
  details?: Record<string, unknown>;
}

let csrf = '';

export async function openSession(): Promise<string> {
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error('session');
  const body = (await response.json()) as { csrf: string; version: string };
  csrf = body.csrf;
  return body.version;
}

export async function call<T>(method: string, params: object = {}): Promise<T> {
  const response = await fetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
    body: JSON.stringify(params),
  });
  const body = (await response.json()) as { result?: T; error?: { code: string; message: string; details?: Record<string, unknown> } };
  if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, details: body.error.details });
  return body.result as T;
}

/** Message bref, lu aussi par les lecteurs d'écran. */
export function notify(text: string, kind: 'info' | 'error' = 'info'): void {
  const area = document.getElementById('notice');
  if (!area) return;
  fill(area, h('p', { className: kind }, text));
  window.setTimeout(() => area.textContent === text && area.replaceChildren(), 8000);
}

/** Exécute une action et affiche l'erreur éventuelle. Renvoie null en cas d'échec. */
export async function attempt<T>(action: () => Promise<T>, done = ''): Promise<T | null> {
  try {
    const result = await action();
    if (done) notify(done);
    return result;
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), 'error');
    return null;
  }
}
