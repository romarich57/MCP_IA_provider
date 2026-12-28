import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tempDir } from './git-repo.ts';

/**
 * Isole les vrais CLIs : dossier personnel temporaire, aucun accès de la machine hôte, et un modèle local.
 * Codex refuse un CODEX_HOME placé dans le dossier temporaire du système, d'où le dossier sous HOME.
 */
export function isolateEngines(modelUrl: string): string {
  const home = tempDir('orchestrator-home-');
  for (const name of Object.keys(process.env))
    if (/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|OPENCODE|GEMINI|GOOGLE|AWS)/i.test(name)) delete process.env[name];
  const codexHome = join(homedir(), `.orchestrator-test-codex-${process.pid}`);
  const opencode = join(home, '.config', 'opencode');
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(opencode, { recursive: true });
  writeFileSync(
    join(codexHome, 'config.toml'),
    `model = "fake-model"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${modelUrl}/v1"\nwire_api = "responses"\nenv_key = "FAKE_KEY"\nrequest_max_retries = 0\nstream_max_retries = 0\n`,
  );
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    name: 'Fake',
    options: { baseURL: `${modelUrl}/v1`, apiKey: 'x' },
    models: { 'fake-model': { name: 'Fake', tool_call: true, limit: { context: 100_000, output: 4000 } } },
  };
  writeFileSync(
    join(opencode, 'opencode.json'),
    JSON.stringify({
      model: 'fake/fake-model',
      small_model: 'fake/fake-model',
      autoupdate: false,
      share: 'disabled',
      provider: { fake: provider },
    }),
  );
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    CODEX_HOME: codexHome,
    FAKE_KEY: 'x',
    ANTHROPIC_BASE_URL: modelUrl,
    ANTHROPIC_API_KEY: 'fake-key',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_RETRIES: '0',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  });
  return codexHome;
}
