import type { IKeyValueStore } from '../../domain/ports/repositories.ts';
import type { IEventBus } from '../../domain/ports/services.ts';
import { AppError } from '../../domain/model/app-error.ts';
import { settingsSchema, type Profile, type Settings } from './settings.ts';

const KEY = 'settings';

export class SettingsService {
  private current: Settings;

  constructor(
    private readonly store: IKeyValueStore,
    private readonly bus: IEventBus,
  ) {
    this.current = settingsSchema.parse(store.get(KEY) ?? {});
  }

  get(): Settings {
    return this.current;
  }

  update(patch: unknown): Settings {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new AppError('INVALID_INPUT', 'Réglages invalides');
    const parsed = settingsSchema.safeParse({ ...this.current, ...patch });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AppError('INVALID_INPUT', `Réglage invalide « ${issue?.path.join('.') ?? ''} » : ${issue?.message ?? ''}`);
    }
    this.current = parsed.data;
    this.store.set(KEY, parsed.data);
    this.bus.publish({ type: 'settings' });
    return parsed.data;
  }

  /** Accepte la clé (`coder`) ou le nom affiché (« Développeur »). */
  profile(name: string): { key: string; profile: Profile } {
    const wanted = name.trim().toLowerCase();
    const entry = Object.entries(this.current.profiles).find(([key, profile]) => key === wanted || profile.label.toLowerCase() === wanted);
    if (!entry) {
      const known = Object.entries(this.current.profiles).map(([key, profile]) => `${key} (${profile.label})`);
      throw new AppError('NOT_FOUND', `Profil inconnu : ${name}. Disponibles : ${known.join(', ')}`);
    }
    return { key: entry[0], profile: entry[1] };
  }
}
