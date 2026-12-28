import { AppError } from '../../domain/model/app-error.ts';
import type { AgentTarget } from '../../domain/model/agent-session.ts';
import { errorMessage } from '../../domain/model/app-error.ts';
import type { AgentProvider, AuthStatus, IProviderRegistry, ProviderCapabilities, ProviderDetection } from '../../domain/ports/provider.ts';
import type { IClock } from '../../domain/ports/services.ts';
import type { SettingsService } from '../settings/settings-service.ts';

export interface ProviderReport {
  id: string;
  name: string;
  enabled: boolean;
  detection: ProviderDetection;
  auth: AuthStatus;
  models: string[];
  capabilities: ProviderCapabilities;
  checkedAt: number;
}

const CACHE_MS = 60_000;
type ProviderId = keyof ReturnType<SettingsService['get']>['providers'];

/** État vérifié des moteurs, gardé une minute pour ne pas relancer les CLIs à chaque appel. */
export class ProviderMonitor {
  private readonly cache = new Map<string, Promise<ProviderReport>>();
  private readonly times = new Map<string, number>();

  constructor(
    private readonly providers: IProviderRegistry,
    private readonly settings: SettingsService,
    private readonly clock: IClock,
  ) {}

  reports(refresh = false): Promise<ProviderReport[]> {
    return Promise.all(this.providers.list().map((provider) => this.report(provider, refresh)));
  }

  isEnabled(id: string): boolean {
    return this.settings.get().providers[id as ProviderId]?.enabled ?? true;
  }

  /** Vérifie un choix explicite, ou prend le premier moteur utilisable. */
  async resolve(target: AgentTarget | null, avoid: string | null = null): Promise<AgentTarget> {
    if (target) {
      const provider = this.providers.get(target.provider);
      if (!this.isEnabled(provider.id)) throw new AppError('PROVIDER_UNAVAILABLE', `${provider.displayName} est désactivé dans les réglages`);
      const report = await this.report(provider, false);
      if (!report.detection.installed) throw new AppError('PROVIDER_UNAVAILABLE', `${provider.displayName} est introuvable sur cette machine`);
      if (report.auth.state === 'unauthenticated') throw new AppError('PROVIDER_UNAVAILABLE', `${provider.displayName} n'est pas connecté. Lance « ${report.auth.loginCommand} » dans un terminal.`);
      return target;
    }
    const usable = (await this.reports()).filter((report) => report.enabled && report.detection.installed && report.auth.state !== 'unauthenticated');
    // Un relecteur différent du développeur donne un avis plus indépendant.
    const choice = usable.find((report) => report.id !== avoid) ?? usable[0];
    if (!choice) throw new AppError('PROVIDER_UNAVAILABLE', 'Aucun moteur utilisable. Lance « mcp-agent-orchestrator doctor » pour voir ce qui manque.');
    return { provider: choice.id, model: null };
  }

  private report(provider: AgentProvider, refresh: boolean): Promise<ProviderReport> {
    const cached = this.cache.get(provider.id);
    if (cached && !refresh && this.clock.now() - (this.times.get(provider.id) ?? 0) < CACHE_MS) return cached;
    const pending = this.inspect(provider);
    this.cache.set(provider.id, pending);
    this.times.set(provider.id, this.clock.now());
    return pending;
  }

  private async inspect(provider: AgentProvider): Promise<ProviderReport> {
    const enabled = this.isEnabled(provider.id);
    const base = { id: provider.id, name: provider.displayName, enabled, capabilities: provider.capabilities, checkedAt: this.clock.now() };
    const detection = await provider.discovery.detect().catch((error: unknown): ProviderDetection => ({ installed: false, version: null, location: null, detail: errorMessage(error) }));
    if (!detection.installed || !enabled) return { ...base, detection, auth: { state: 'unknown', detail: enabled ? 'Non installé' : 'Désactivé' }, models: [] };
    const [auth, models] = await Promise.all([provider.auth.check(), provider.discovery.listModels().catch(() => [])]);
    const skip = this.settings.get().providers[provider.id as ProviderId]?.skipAuthCheck && auth.state === 'unauthenticated';
    return { ...base, detection, auth: skip ? { state: 'unknown', detail: 'Vérification désactivée dans les réglages' } : auth, models };
  }
}
