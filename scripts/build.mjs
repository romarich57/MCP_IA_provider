import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
for (const project of ['tsconfig.json', 'tsconfig.dashboard.json']) {
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', project], { stdio: 'inherit' });
}
const source = 'src/presentation/dashboard';
if (existsSync(source)) {
  for (const file of readdirSync(source).filter((name) => /\.(html|css|svg)$/.test(name)))
    copyFileSync(`${source}/${file}`, `dist/presentation/dashboard/${file}`);
}
chmodSync('dist/presentation/cli/main.js', 0o755);
