import { AppError } from '../../domain/model/app-error.ts';

export type ConditionScope = Record<string, Record<string, unknown>>;

const TERM = /^(!?)\s*([\w-]+)\.([\w-]+)(?:\s*(==|!=)\s*(true|false|-?\d+|'[^']*'|"[^"]*"))?$/;

/**
 * Évalue `etape.champ`, `!etape.champ`, `etape.champ == 'x'`, combinés par `&&` et `||`.
 * Volontairement minimal : un fichier YAML ne doit jamais pouvoir exécuter de code.
 */
export function evaluateCondition(expression: string, scope: ConditionScope): boolean {
  return expression.split('||').some((group) => group.split('&&').every((term) => evaluateTerm(term.trim(), scope)));
}

/** Étapes citées, pour vérifier un workflow avant de le lancer. */
export function conditionSteps(expression: string): string[] {
  return expression.split(/\|\||&&/).map((term) => {
    const match = TERM.exec(term.trim());
    if (!match) throw new AppError('INVALID_INPUT', `Condition invalide : « ${term.trim()} »`);
    return match[2] ?? '';
  });
}

function evaluateTerm(term: string, scope: ConditionScope): boolean {
  const match = TERM.exec(term);
  if (!match) throw new AppError('INVALID_INPUT', `Condition invalide : « ${term} »`);
  const [, negate, step = '', field = '', operator, literal] = match;
  const value = scope[step]?.[field];
  if (!operator || literal === undefined) return negate ? !value : Boolean(value);
  const equal = value === parseLiteral(literal);
  return (operator === '==') !== Boolean(negate) ? equal : !equal;
}

function parseLiteral(literal: string): unknown {
  return /^['"]/.test(literal) ? literal.slice(1, -1) : (JSON.parse(literal) as unknown);
}
