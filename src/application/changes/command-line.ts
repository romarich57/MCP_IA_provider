import { AppError } from '../../domain/model/app-error.ts';

/** Découpe une commande en arguments. Les opérateurs de shell sont refusés, car aucun shell n'est lancé. */
export function parseCommandLine(command: string): [string, ...string[]] {
  const args: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (const char of command.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else if (/[|&;<>`$()\n]/.test(char)) {
      throw new AppError('INVALID_INPUT', `Caractère de shell non accepté : « ${char} ». Mets la commande dans un script du projet.`);
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) throw new AppError('INVALID_INPUT', 'Guillemet non fermé dans la commande');
  if (started) args.push(current);
  const [file, ...rest] = args;
  if (!file) throw new AppError('INVALID_INPUT', 'Commande vide');
  return [file, ...rest];
}
