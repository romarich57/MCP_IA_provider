import { h } from './dom.ts';

const LABELS: Record<string, [string, string]> = {
  CREATED: ['Créé', 'idle'],
  QUEUED: ['En file', 'idle'],
  STARTING: ['Démarre', 'busy'],
  WORKING: ['Travaille', 'busy'],
  WAITING_INPUT: ['Attend ta réponse', 'warn'],
  WAITING_PROVIDER: ['Attend le moteur', 'warn'],
  PAUSING: ['Se met en pause', 'idle'],
  PAUSED: ['En pause', 'idle'],
  COMPLETED: ['Terminé', 'ok'],
  FAILED: ['Échec', 'bad'],
  BLOCKED: ['Bloqué', 'bad'],
  CANCELLING: ['S’arrête', 'idle'],
  CANCELLED: ['Annulé', 'idle'],
  INTERRUPTED: ['Interrompu', 'warn'],
  RUNNING: ['En cours', 'busy'],
  WAITING_APPROVAL: ['Attend ton accord', 'warn'],
  COMPLETED_WITH_ISSUES: ['Terminé, avec des points ouverts', 'warn'],
  pending: ['À venir', 'idle'],
  running: ['En cours', 'busy'],
  done: ['Fait', 'ok'],
  skipped: ['Non exécuté', 'idle'],
  failed: ['Échec', 'bad'],
  waiting_approval: ['Attend ton accord', 'warn'],
  validated: ['Validée', 'ok'],
  integrated: ['Fusionnée', 'ok'],
  blocked: ['Bloquée', 'bad'],
  PENDING: ['En attente', 'idle'],
  PROCESSING: ['En cours', 'busy'],
  DELIVERED: ['Reçu', 'ok'],
  DEAD_LETTER: ['Abandonné', 'bad'],
};

export function pill(state: string): HTMLSpanElement {
  const [label, tone] = LABELS[state] ?? [state, 'idle'];
  return h('span', { className: `pill ${tone}` }, label);
}

export const time = (at: number): string =>
  new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ago(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `il y a ${seconds} s`;
  if (seconds < 3600) return `il y a ${Math.round(seconds / 60)} min`;
  return seconds < 86_400 ? `il y a ${Math.round(seconds / 3600)} h` : new Date(at).toLocaleDateString('fr-FR');
}

export const firstLine = (text: string, max = 90): string => {
  const line = text.replace(/^#+\s*/, '').split('\n', 1)[0] ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
};
