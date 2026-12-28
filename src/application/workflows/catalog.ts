import type { WorkflowDefinition } from './definition.ts';

export interface CatalogEntry {
  name: string;
  description: string;
  origin: 'builtin' | 'repository';
  source: string;
  definition: WorkflowDefinition | null;
  error: string | null;
}

export interface IWorkflowCatalog {
  list(repoPath: string | null): CatalogEntry[];
  get(name: string, repoPath: string | null): CatalogEntry & { definition: WorkflowDefinition };
}
