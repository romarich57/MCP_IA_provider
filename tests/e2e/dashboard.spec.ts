import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startDaemon, type TestDaemon } from '../support/daemon.ts';
import { createRepo, removeDir } from '../support/git-repo.ts';

let daemon: TestDaemon;
let repo: string;
let page: Page;
const problems: string[] = [];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  daemon = await startDaemon();
  repo = createRepo({ 'README.md': '# Test\n', 'check.mjs': 'process.exit(0);\n' });
  page = await browser.newPage();
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto((await daemon.call('dashboard')).url);
});
test.afterAll(async () => {
  await page.close();
  await daemon.close();
  removeDir(repo);
});

const go = (name: string) =>
  page
    .getByRole('navigation')
    .getByRole('link', { name: new RegExp(name) })
    .click();
const shot = async (name: string): Promise<void> => {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true });
};

test('affiche la connexion et les quatre harnais', async () => {
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await page.getByRole('button', { name: /Antigravity/ }).click();
  await expect(page.getByText('"mcpServers"')).toBeVisible();
  await shot('1-connexion');
});

test('affiche l’état réel des moteurs', async () => {
  await go('Providers');
  await expect(page.getByText('0.180.0')).toBeVisible();
  await page.getByRole('button', { name: 'Régler' }).nth(1).click();
  await expect(page.getByText('Reprise de session (oui)').nth(1)).toBeVisible();
  await shot('2-providers');
});

test('modifie un profil', async () => {
  await go('Profils');
  await page.getByRole('button', { name: /Relecteur/ }).click();
  await page.getByLabel('Nom').fill('Critique');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('button', { name: /Critique/ })).toBeVisible();
  expect((await daemon.call('settings.get')).profiles.reviewer.label).toBe('Critique');
  await shot('3-profils');
});

test('lance un agent, suit son travail en direct et lui écrit', async () => {
  await go('Agents');
  await page.getByRole('button', { name: 'Lancer un agent' }).click();
  await page.getByLabel('Dépôt Git').fill(repo);
  await page.getByLabel('Tâche').fill('@@sleep 1200\n@@write page.txt <img src=x onerror=alert(1)>');
  await page.getByRole('button', { name: 'Lancer', exact: true }).click();
  await expect(page.locator('#main .body .pill').getByText('Travaille').first()).toBeVisible();
  await expect(page.locator('#main .body .pill').getByText('Terminé').first()).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Écrire à cet agent').fill('@@write deux.txt 2');
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(page.getByText('2 tour(s) terminé(s)')).toBeVisible({ timeout: 15_000 });
  await shot('4-agent');
});

test('arrête un agent', async () => {
  const { agentId } = await daemon.call('agents.spawn', { repoPath: repo, task: '@@sleep 60000' });
  await page.goto(`${page.url().split('#')[0]}#/agents/${agentId}`);
  await page.getByRole('button', { name: 'Arrêter' }).click();
  await expect(page.locator('#main .body .pill').getByText('Annulé').first()).toBeVisible({ timeout: 15_000 });
});

test('montre le diff sans l’interpréter, puis fusionne après confirmation', async () => {
  await go('Modifications');
  await page.locator('.side button').first().click();
  await expect(page.locator('pre.diff')).toContainText('<img src=x onerror=alert(1)>');
  await shot('5-modifications');
  await page.getByRole('button', { name: 'Fusionner' }).click();
  expect(existsSync(join(repo, 'page.txt'))).toBe(false);
  await page.getByRole('button', { name: 'Oui, fusionner' }).click();
  await expect(page.getByText('Modifications fusionnées')).toBeVisible();
  expect(existsSync(join(repo, 'page.txt'))).toBe(true);
});

test('demande l’accord pour une commande, puis suit un workflow', async () => {
  await go('Workflows');
  await page.getByRole('button', { name: 'Lancer un workflow' }).click();
  await page.getByLabel('Workflow').selectOption('code-and-review');
  await page.getByLabel('Dépôt Git').fill(repo);
  await page.getByLabel('Objectif').fill('@@write flux.txt BUG');
  await page.getByLabel('Commande de test').fill('node check.mjs');
  await page.getByRole('button', { name: 'Lancer', exact: true }).click();
  await page.getByRole('button', { name: 'Autoriser et lancer' }).click();
  await expect(page.getByRole('link', { name: 'Relire et fusionner' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Testée')).toBeVisible();
  await shot('6-workflow');
});

test('liste les échanges et modifie un réglage', async () => {
  await go('Messages');
  await expect(page.getByText('Toi → Développeur (codex)').first()).toBeVisible();
  await shot('7-messages');
  await go('Réglages');
  await page.getByLabel('Agents en parallèle').fill('5');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Réglages enregistrés')).toBeVisible();
  expect((await daemon.call('settings.get')).maxConcurrentAgents).toBe(5);
  await expect(page.getByText('node check.mjs')).toBeVisible();
  await shot('8-reglages');
});

test('reste utilisable sur un petit écran, sans erreur dans la console', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of ['Connexion', 'Agents', 'Modifications', 'Réglages']) {
    await go(name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  // Le seul refus attendu est la demande d'accord pour la commande de test.
  expect(problems.filter((text) => !text.includes('403'))).toEqual([]);
});
