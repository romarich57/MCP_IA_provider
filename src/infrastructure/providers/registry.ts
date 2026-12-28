import { AppError } from '../../domain/model/app-error.ts';
import type { AgentProvider, IProviderRegistry } from '../../domain/ports/provider.ts';

export class ProviderRegistry implements IProviderRegistry {
  private readonly providers: ReadonlyMap<string, AgentProvider>;

  constructor(providers: readonly AgentProvider[]) {
    this.providers = new Map(providers.map((provider) => [provider.id, provider]));
  }

  get(id: string): AgentProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new AppError('NOT_FOUND', `Provider inconnu : ${id}. Disponibles : ${[...this.providers.keys()].join(', ')}`);
    return provider;
  }

  list(): AgentProvider[] {
    return [...this.providers.values()];
  }
}
