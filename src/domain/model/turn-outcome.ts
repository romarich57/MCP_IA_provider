export type OutcomeStatus = 'done' | 'question' | 'blocked';

export interface ReviewIssue {
  severity: 'critical' | 'major' | 'minor';
  description: string;
  file: string | null;
  line: number | null;
}

export interface PlannedTask {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
}

export interface TurnOutcome {
  status: OutcomeStatus;
  summary: string;
  question: string | null;
  /** null : le relecteur n'a pas donné de verdict exploitable. */
  requiresChanges: boolean | null;
  issues: ReviewIssue[];
  tasks: PlannedTask[];
  /** false : le moteur n'a pas respecté le format, le résumé est son texte brut. */
  structured: boolean;
  messageId: string;
  commit: string | null;
  finishedAt: number;
}
