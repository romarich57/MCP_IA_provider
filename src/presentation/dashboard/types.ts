export interface AgentView {
  agentId: string;
  name: string;
  profile: string;
  provider: string;
  model: string | null;
  state: string;
  readOnly: boolean;
  objective: string;
  turns: number;
  question: { text: string; options: string[] } | null;
  result: {
    status: string;
    summary: string;
    requiresChanges: boolean | null;
    issues: { severity: string; description: string; file: string | null; line: number | null }[];
    structured: boolean;
  } | null;
  error: { code: string; message: string } | null;
  test: { command: string; passed: boolean; commit: string | null } | null;
  branch: string | null;
  baseCommit: string | null;
  commit: string | null;
  hasChanges: boolean;
  mergedCommit: string | null;
  workflowId: string | null;
  retryAt: number | null;
  lastActivityAt: number;
  recentActivity: string[];
}

export interface AgentDetail extends AgentView {
  repoPath: string;
  cwd: string;
  worktreeRemoved: boolean;
  nativeSessionId: string | null;
  createdAt: number;
  startedAt: number | null;
  lastTest: { command: string; passed: boolean; output: string; commit: string | null } | null;
}

export interface MessageView {
  id: string;
  from: string;
  to: string;
  type: string;
  content: string;
  status: string;
  attempts: number;
  createdAt: number;
  workflowId: string | null;
  error: string | null;
}

export interface WorkflowView {
  workflowId: string;
  name: string;
  state: string;
  objective: string;
  repoPath: string;
  testCommand: string | null;
  plan: { status: string; error: string | null } | null;
  error: string | null;
  createdAt: number;
  tasks: {
    id: string;
    title: string;
    status: string;
    tested: boolean;
    round: number;
    coderId: string | null;
    issues: string[];
    steps: { id: string; status: string; error: string | null; commit: string | null }[];
  }[];
}

export interface ProviderView {
  id: string;
  name: string;
  enabled: boolean;
  detection: { installed: boolean; version: string | null; detail: string | null };
  auth: { state: string; detail: string; loginCommand?: string };
  models: string[];
  capabilities: Record<string, boolean>;
}

export interface Target {
  provider: string;
  model: string | null;
}

export interface Profile {
  label: string;
  kind: string;
  instructions: string;
  primary: Target | null;
  fallback: Target[];
  allowCommands: boolean;
}

export interface Settings {
  [key: string]: unknown;
  profiles: Record<string, Profile>;
  providers: Record<string, { enabled: boolean; executable: string; url?: string | null; skipAuthCheck: boolean }>;
}

export interface View {
  element: HTMLElement;
  /** Appelé après un événement du daemon. */
  refresh?: () => void | Promise<void>;
}
