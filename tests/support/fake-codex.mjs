#!/usr/bin/env node
// Imite l'interface de `codex exec --json` observée avec codex-cli 0.180.0. Sert à la CI, qui n'a pas les vrais moteurs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

if (args[0] === '--version') console.log('codex-cli 0.180.0');
else if (args[0] === 'login') console.log('Logged in using ChatGPT');
else if (args[0] === 'mcp') console.log('[]');
else if (args[0] === 'exec') await run();

async function run() {
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const resumed = args.includes('resume') ? args[args.indexOf('--json') + 1] : null;
  const readOnly = args[args.indexOf('--sandbox') + 1] === 'read-only';
  // Arrêt avant toute confirmation : le message n'a pas été reçu.
  if (prompt.includes('@@crash')) process.exit(7);
  emit({ type: 'thread.started', thread_id: resumed ?? `thread-${process.pid}-${Date.now()}` });
  emit({ type: 'turn.started' });
  const sleep = /@@sleep (\d+)/.exec(prompt);
  if (sleep) await delay(Number(sleep[1]));
  const failure = /@@fail (.+)/.exec(prompt);
  if (failure) return emit({ type: 'turn.failed', error: { message: failure[1] } });
  if (prompt.includes('"requiresChanges"')) return finish(review(prompt));
  const fix = prompt.includes('Fix the problems below') ? /Contient BUG \(([^:)]+)/.exec(prompt)?.[1] : null;
  const writes = fix ? [[fix, 'FIXED']] : [...prompt.matchAll(/^@@write (\S+) (.+)$/gm)].map((match) => [match[1], match[2]]);
  if (writes.length > 0 && !readOnly) {
    for (const [path, content] of writes) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${content}\n`);
    }
    emit({
      type: 'item.completed',
      item: { id: 'item_1', type: 'file_change', changes: writes.map(([path]) => ({ path, kind: 'add' })), status: 'completed' },
    });
  }
  const end = /@@end (.+)/.exec(prompt);
  finish(end ? JSON.parse(end[1]) : { status: 'done', summary: 'Terminé' });
}

function review(prompt) {
  const bug = /^\+\+\+ b\/(.+)\n(?:(?!^diff )[\s\S])*?^\+.*BUG/m.exec(prompt);
  return bug
    ? {
        status: 'done',
        summary: 'À corriger',
        requiresChanges: true,
        issues: [{ severity: 'major', description: 'Contient BUG', file: bug[1], line: 1 }],
      }
    : { status: 'done', summary: 'Correct', requiresChanges: false, issues: [] };
}

function finish(block) {
  emit({
    type: 'item.completed',
    item: { id: 'item_9', type: 'agent_message', text: `Résultat\n\`\`\`orchestrator\n${JSON.stringify(block)}\n\`\`\`` },
  });
  emit({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } });
}
