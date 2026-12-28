import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** Vérifie les règles d'architecture : sens des dépendances, cycles et taille des fichiers. */
const FORBIDDEN = {
  domain: ['application', 'infrastructure', 'presentation', 'bootstrap', 'daemon'],
  application: ['infrastructure', 'presentation', 'bootstrap', 'daemon'],
  infrastructure: ['presentation', 'bootstrap', 'daemon'],
};
const files = readdirSync('src', { recursive: true })
  .map(String)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => join('src', name));
const imports = new Map();
const problems = [];

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  if (source.split('\n').length > 401) problems.push(`${file} dépasse 400 lignes`);
  const layer = relative('src', file).split(/[\\/]/)[0];
  const targets = [];
  for (const match of source.matchAll(/^(import|export)\s+(type\s)?[^;]*?from\s+'(\.[^']+)'/gm)) {
    const target = relative('.', resolve(dirname(file), match[3])).replace(/\.js$/, '.ts');
    if (FORBIDDEN[layer]?.includes(relative('src', target).split(/[\\/]/)[0])) problems.push(`${file} ne doit pas importer ${target}`);
    if (!match[2]) targets.push(target);
  }
  if (layer === 'domain' && /from '(?!\.|node:crypto)/.test(source)) problems.push(`${file} : le domaine ne dépend d'aucun paquet`);
  imports.set(file, targets);
}

const done = new Set();
const visit = (file, path) => {
  if (path.includes(file)) return problems.push(`Cycle : ${[...path.slice(path.indexOf(file)), file].join(' → ')}`);
  if (done.has(file)) return;
  for (const target of imports.get(file) ?? []) visit(target, [...path, file]);
  done.add(file);
};
for (const file of files) visit(file, []);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Architecture vérifiée : ${files.length} fichiers`);
