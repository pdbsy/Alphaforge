import assert from 'node:assert/strict';
import { previewServer } from './preview.mjs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { verifyInstallation } from '../coverage/toolchain.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const driver = resolve(root, '.checks/solana-browser/package');
const lock = JSON.parse(await readFile(join(root, 'planning/coverage-toolchain.lock.json'), 'utf8'));
verifyInstallation(driver, lock.browser.installedFiles);
const { chromium } = await import(pathToFileURL(join(driver, 'index.mjs')).href);
const chrome = process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp(join(tmpdir(), 'alphaforge-solana-chrome-'));
const server = previewServer();
let context;
const errors = [];
try {
  await new Promise((yes, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', yes);
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: chrome,
      headless: true,
      serviceWorkers: 'block',
    });
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin !== base) {
        errors.push('External request');
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base + '/');
    await page.getByRole('heading', { name: 'Strategy market' }).waitFor();
    return page;
  }
  let page = await launch();
  const ticket = () => page.getByRole('button', { name: /^Simulate / });
  async function run(action, sequence, amount) {
    await page.getByLabel('Operation').selectOption(action);
    if (amount) await page.getByLabel(/^Amount /).fill(amount);
    await ticket().click();
    await page
      .getByRole('status')
      .filter({ hasText: 'Recorded simulation #' + sequence + '.' })
      .waitFor();
  }
  const stale = await context.newPage();
  await stale.goto(page.url());
  const staleBuy = stale.getByRole('button', { name: 'Simulate buy' });
  await staleBuy.waitFor();
  await page.route('**/api/solana/simulate', (route) => route.fulfill({ status: 503, body: '' }), {
    times: 1,
  });
  await ticket().click();
  await page.getByRole('status').filter({ hasText: 'Local Solana simulation failed' }).waitFor();
  assert.equal(await page.locator('details').count(), 0);
  await page.route(
    '**/api/solana/simulate',
    (route) => route.fulfill({ json: { computeUnits: 1, settlement: {} } }),
    { times: 1 },
  );
  await ticket().click();
  await page.getByRole('status').filter({ hasText: 'different settlement' }).waitFor();
  assert.equal(await page.locator('details').count(), 0);
  await run('claim', 1);
  // Submit without focusing the tab, so its preview still refers to revision zero.
  await staleBuy.evaluate((button) => button.click());
  await stale.getByRole('status').filter({ hasText: 'market changed in another tab' }).waitFor();
  assert.equal(await stale.locator('details').count(), 1);
  await stale.close();
  assert.equal(await ticket().isDisabled(), true);
  await run('buy', 2, '1');
  const receipt = page.locator('details').first();
  await receipt.locator('summary').click();
  assert.equal(JSON.parse(await receipt.locator('pre').innerText()).length, 1);
  assert.match(await receipt.textContent(), /LiteSVM · [\d,]+ compute units/);
  await page.getByRole('button', { name: 'TSLA PASS', exact: true }).click();
  await page.getByLabel('Operation').selectOption('mint');
  await page.getByLabel('Settlement asset').selectOption('AF-USDC');
  await run('mint', 3, '20');
  await run('deposit', 4, '12');
  await page.getByLabel('Fixture wallet').selectOption('bob');
  await page.getByLabel('Operation').selectOption('withdraw');
  assert.equal(await ticket().isDisabled(), true);
  await context.close();
  page = await launch();
  assert.equal(await page.locator('details').count(), 4);
  await page.getByRole('button', { name: 'TSLA PASS', exact: true }).click();
  await run('withdraw', 5, '12');
  await page.getByLabel('Fixture wallet').selectOption('launchTester');
  await page.getByLabel('Operation').selectOption('mint');
  await page.getByLabel('Settlement asset').selectOption('AF-USDC');
  await run('mint', 6, '499980');
  await page.getByText('Trading open', { exact: true }).waitFor();
  await page.getByLabel('Fixture wallet').selectOption('bob');
  await page.getByLabel('Operation').selectOption('buy');
  await page.getByLabel('Settlement asset').selectOption('SOL');
  await run('buy', 7, '1');
  await run('sell', 8, '25');
  assert.deepEqual(errors, []);
  console.log(
    'Chrome: simulator failure preserves ledger, SOL buy, native market receipt, claim replay, stale-tab refusal, TSLA mint, Vault deposit, owner isolation, withdrawal after full browser restart, final mint, launch and SOL sale passed.',
  );
} finally {
  await context?.close();
  if (server.listening) await new Promise((done) => server.close(done));
  await rm(profile, { recursive: true, force: true });
}
