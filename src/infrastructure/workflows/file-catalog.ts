import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogEntry, IWorkflowCatalog } from '../../application/workflows/catalog.ts';
import { parseWorkflow, type WorkflowDefinition } from '../../application/workflows/definition.ts';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';

const REPO_FOLDER = '.orchestrator/workflows';
const MAX_FILE_BYTES = 100_000;

/** Workflows fournis avec le paquet, et ceux du dépôt courant. */
export class FileWorkflowCatalog implements IWorkflowCatalog {
  constructor(private readonly builtinFolder: string) {}

  list(repoPath: string | null): CatalogEntry[] {
    const repository = repoPath ? this.read(join(repoPath, REPO_FOLDER), 'repository') : [];
    const names = new Set(repository.map((entry) => entry.name));
    return [...repository, ...this.read(this.builtinFolder, 'builtin').filter((entry) => !names.has(entry.name))];
  }

  get(name: string, repoPath: string | null): CatalogEntry & { definition: WorkflowDefinition } {
    const entries = this.list(repoPath);
    const entry = entries.find((item) => item.name === name);
    if (!entry) throw new AppError('NOT_FOUND', `Workflow inconnu : ${name}. Disponibles : ${entries.map((item) => item.name).join(', ')}`);
    if (!entry.definition) throw new AppError('INVALID_INPUT', `${name} : ${entry.error ?? 'invalide'}`);
    return { ...entry, definition: entry.definition };
  }

  private read(folder: string, origin: CatalogEntry['origin']): CatalogEntry[] {
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((file) => /\.ya?ml$/.test(file))
      .sort()
      .map((file) => {
        const path = join(folder, file);
        const fallback = { name: file.replace(/\.ya?ml$/, ''), description: '', origin, source: '', definition: null };
        try {
          if (statSync(path).size > MAX_FILE_BYTES) return { ...fallback, error: 'Fichier trop gros' };
          const source = readFileSync(path, 'utf8');
          const definition = parseWorkflow(source);
          return { name: definition.name, description: definition.description ?? '', origin, source, definition, error: null };
        } catch (error) {
          return { ...fallback, error: errorMessage(error) };
        }
      });
  }
}
