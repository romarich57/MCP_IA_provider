import { z } from 'zod';

const target = z.object({ provider: z.string().min(1).max(40), model: z.string().min(1).max(200).nullable().default(null) });

export const profileSchema = z.object({
  label: z.string().min(1).max(60),
  kind: z.enum(['coder', 'reviewer', 'planner']),
  instructions: z.string().max(8000).default(''),
  /** null : premier moteur disponible. */
  primary: target.nullable().default(null),
  fallback: z.array(target).max(5).default([]),
  /** Autorise les commandes shell hors bac à sable (OpenCode, Claude Code). Codex reste toujours en bac à sable. */
  allowCommands: z.boolean().default(false),
});
export type Profile = z.infer<typeof profileSchema>;

const cliProvider = (executable: string) =>
  z.object({
    enabled: z.boolean().default(true),
    executable: z.string().min(1).max(500).default(executable),
    /** Pour un moteur configuré avec un fournisseur personnalisé, que sa commande de connexion ne connaît pas. */
    skipAuthCheck: z.boolean().default(false),
  });

const localUrl = z.url().refine((value) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname), {
  error: 'Seule une adresse locale est acceptée',
});

export const DEFAULT_PROFILES: Record<string, z.input<typeof profileSchema>> = {
  coder: {
    label: 'Développeur',
    kind: 'coder',
    instructions:
      'Fais uniquement la tâche demandée, dans le style du projet. Si une information indispensable manque, pose une question au lieu de deviner.',
  },
  reviewer: {
    label: 'Relecteur',
    kind: 'reviewer',
    instructions:
      'Relis les modifications. Signale les vrais problèmes, avec le fichier et la ligne. Ne demande pas de refonte hors sujet.',
  },
  planner: {
    label: 'Planificateur',
    kind: 'planner',
    instructions: 'Découpe l’objectif en tâches petites, testables et aussi indépendantes que possible.',
  },
};

export const settingsSchema = z.object({
  port: z.number().int().min(0).max(65535).default(3100),
  maxConcurrentAgents: z.number().int().min(1).max(20).default(3),
  maxReviewRounds: z.number().int().min(1).max(20).default(2),
  maxRetries: z.number().int().min(1).max(10).default(3),
  idleTimeoutMinutes: z.number().min(0.01).max(240).default(10),
  turnTimeoutMinutes: z.number().min(0.01).max(1440).default(90),
  testTimeoutMinutes: z.number().min(0.01).max(240).default(15),
  quotaRetryMinutes: z.number().min(0.01).max(1440).default(30),
  /** chat : accord donné dans le harnais. dashboard : seulement par un clic dans l'interface. */
  mergeApproval: z.enum(['chat', 'dashboard']).default('chat'),
  allowAutoMerge: z.boolean().default(false),
  removeWorktreeAfterMerge: z.boolean().default(true),
  worktreeRetentionDays: z.number().int().min(1).max(365).default(14),
  maxWorktreesMb: z.number().int().min(100).max(1_000_000).default(10_000),
  logRetentionDays: z.number().int().min(1).max(365).default(30),
  mcpHttp: z.boolean().default(false),
  profiles: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), profileSchema).prefault(DEFAULT_PROFILES),
  providers: z
    .object({
      opencode: cliProvider('opencode')
        .extend({ url: localUrl.nullable().default(null) })
        .prefault({}),
      codex: cliProvider('codex').prefault({}),
      claude: cliProvider('claude').prefault({}),
    })
    .prefault({}),
});
export type Settings = z.infer<typeof settingsSchema>;
