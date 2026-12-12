import assert from 'node:assert/strict';
import { previewServer } from './preview.mjs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { verifyInstallation } from '../coverage/toolchain.mjs';
import { accounts, accountOf } from '../../packages/solana/src/accounts.ts';
import { applyOrder, initialMarket, stockAsset, stockReserve } from '../../packages/solana/src/market.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const driver = resolve(root, '.checks/solana-browser/package');
const lock = JSON.parse(await readFile(join(root, 'planning/coverage-toolchain.lock.json'), 'utf8'));
verifyInstallation(driver, lock.browser.installedFiles);
const { chromium } = await import(pathToFileURL(join(driver, 'index.mjs')).href);
const chrome = process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profiles = await mkdtemp(join(tmpdir(), 'alphaforge-solana-chrome-'));
const server = previewServer();
let context, page, base;
const errors = [];
async function launch(profile) {
  context = await chromium.launchPersistentContext(join(profiles, profile), {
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
  context.on('page', (tab) => tab.on('pageerror', (error) => errors.push(error.message)));
  page = await context.newPage();
  page.setDefaultTimeout(10000);
}
async function openMarket() {
  await page.goto(base + '/');
  await page.getByRole('heading', { name: 'Strategy market' }).waitFor();
}
const ticket = () => page.getByRole('button', { name: /^Simulate / });
const operation = (action) => page.getByLabel('Operation').selectOption(action);
const chooseWallet = (wallet) => page.getByLabel('Fixture wallet').selectOption(wallet);
const chooseStrategy = (s) => page.getByRole('button', { name: s + ' PASS', exact: true }).click();
const status = (text) => page.getByRole('status').filter({ hasText: text }).waitFor();
async function run(action, sequence, amount) {
  await operation(action);
  if (amount !== undefined) await page.getByLabel(/^Amount /).fill(amount);
  await ticket().click();
  await status('Recorded simulation #' + sequence + '.');
}
async function metric(label, expected) {
  const term = page.getByText(label, { exact: true }).and(page.locator('dt'));
  assert.equal(await term.locator('..').locator('dd').innerText(), expected, label);
}
async function blocked(action, text, amount) {
  await operation(action);
  if (amount !== undefined) await page.getByLabel(/^Amount /).fill(amount);
  await page.locator('.quote').filter({ hasText: text }).waitFor();
  assert.ok(await ticket().isDisabled(), action);
}
async function checkMarket() {
  await launch('market');
  await openMarket();
  const stale = await context.newPage();
  await stale.goto(page.url());
  const staleBuy = stale.getByRole('button', { name: 'Simulate buy pass', exact: true });
  await staleBuy.waitFor();
  await page.route('**/api/solana/simulate', (route) => route.fulfill({ status: 503, body: '' }), {
    times: 1,
  });
  await ticket().click();
  await status('Local Solana simulation failed');
  assert.equal(await page.locator('details').count(), 0);
  await page.route(
    '**/api/solana/simulate',
    async (route) => {
      const actual = await route.fetch(),
        result = await actual.json();
      assert.deepEqual(route.request().postDataJSON().vaults, []);
      assert.equal(route.request().postDataJSON().frame, 'regular');
      result.settlement.frame = 'rally';
      await route.fulfill({ json: result });
    },
    { times: 1 },
  );
  await ticket().click();
  await status('different settlement');
  assert.equal(await page.locator('details').count(), 0);
  await run('claim', 1);
  // Submit the old displayed quote without a focus event refreshing this tab.
  await staleBuy.evaluate((button) => button.click());
  await stale.getByRole('status').filter({ hasText: 'market changed in another tab' }).waitFor();
  assert.equal(await stale.locator('details').count(), 1);
  await stale.close();
  await blocked('claim', 'already claimed');
  await run('buy', 2, '1');
  const receipt = page.locator('details').first();
  await receipt.locator('summary').click();
  assert.equal(JSON.parse(await receipt.locator('pre').innerText()).length, 1);
  assert.match(await receipt.textContent(), /LiteSVM · [\d,]+ compute units/);

  // Own AMZN and TSLA stock at their regular marks. Use Bob's restricted grant for AMZN.
  await run('deposit', 3, '120');
  await operation('configureExecutor');
  await page.getByLabel('Total buy limit (AF-USDC)').fill('100');
  await run('configureExecutor', 4);
  await chooseWallet('bob');
  await page.getByLabel('Vault owner').selectOption('alice');
  await blocked('withdraw', 'lacks permission', '1');
  await blocked('stockBuy', 'exceeds the executor mandate', '101');
  await page.getByLabel(/^Amount /).fill('100');
  await page.route(
    '**/api/solana/simulate',
    async (route) => {
      const actual = await route.fetch(),
        result = await actual.json();
      assert.equal(result.settlement.vaults.length, 1);
      result.settlement.vaults[0][1].costBasis = '0';
      await route.fulfill({ json: result });
    },
    { times: 1 },
  );
  await ticket().click();
  await status('different settlement');
  await metric('Vault cash', '120 AF-USDC');
  await metric('Stock cost basis', '0 AF-USDC');
  assert.equal(await page.locator('details').count(), 4);
  await run('stockBuy', 5, '100');
  await metric('Purchases / grant limit', '100 / 100 AF-USDC');
  await blocked('stockBuy', 'exceeds the executor mandate', '1');
  await metric('Stock cost basis', '100 AF-USDC');
  await page
    .getByText(/#5 · Buy stock/)
    .first()
    .waitFor();
  assert.match(await page.locator('details').first().innerText(), /via Bob/);
  await context.close();
  await launch('market');
  await openMarket();
  await metric('Executor', 'Bob');
  await metric('Purchases / grant limit', '100 / 100 AF-USDC');
  await blocked('close', 'Sell the open stock position');
  await run('revokeExecutor', 6);
  await chooseWallet('bob');
  await page.getByLabel('Vault owner').selectOption('alice');
  await blocked('stockSell', 'lacks permission', '1');
  await chooseWallet('alice');
  await chooseStrategy('TSLA');
  await metric('Stock cost basis', '0 AF-USDC');
  await operation('mint');
  await page.getByLabel('Settlement asset').selectOption('AF-USDC');
  await run('mint', 7, '100');
  await run('deposit', 8, '100');
  await run('stockBuy', 9, '100');
  await metric('Stock market value', '100 AF-USDC');
  await metric('Locked PASS', '100 TSLA PASS');
  await context.close();

  await launch('market');
  await openMarket();
  assert.equal(await page.locator('details').count(), 9);
  await metric('Executor', 'None');
  await metric('Stock cost basis', '100 AF-USDC');
  await metric('Vault cash', '20 AF-USDC');
  await page.locator('.holding').filter({ hasText: '1 AMZN share' }).waitFor();
  await chooseStrategy('TSLA');
  await metric('Vault cash', '0 AF-USDC');
  await page.locator('.holding').filter({ hasText: '0.5 TSLA shares' }).waitFor();
  await chooseStrategy('AMZN');
  await operation('stockSell');
  await page.getByLabel('Stock price scenario').selectOption('rally');
  await run('stockSell', 10, '1');
  await metric('Realized P&L', '20 AF-USDC');
  await metric('Withdrawable profit', '20 AF-USDC');
  await operation('withdraw');
  await page.getByLabel(/^Amount /).fill('20');
  await page.locator('.quote').filter({ hasText: 'Return 20 AF-USDC and 0 AMZN PASS to Alice.' }).waitFor();
  await run('withdraw', 11, '20');
  await metric('Locked PASS', '120 AMZN PASS');
  await run('close', 12);
  await metric('Vault status', 'Closed');
  await metric('Locked PASS', '0 AMZN PASS');
  await metric('Vault cash', '0 AF-USDC');

  await chooseStrategy('TSLA');
  await metric('Unrealized P&L', '20 AF-USDC');
  await operation('stockSell');
  await page.getByLabel('Stock price scenario').selectOption('drawdown');
  await run('stockSell', 13, '0.5');
  await metric('Realized P&L', '−20 AF-USDC');
  await metric('Vault cash', '80 AF-USDC');
  await operation('close');
  await page.locator('.quote').filter({ hasText: 'Return 80 AF-USDC and 100 TSLA PASS to Alice.' }).waitFor();
  await run('close', 14);
  await metric('TSLA PASS available', '100');
  await metric('AF-USDC balance', '950');
  await blocked('deposit', 'Vault is closed', '1');
  await chooseWallet('launchTester');
  await operation('mint');
  await page.getByLabel('Settlement asset').selectOption('AF-USDC');
  await run('mint', 15, '499900');
  await page.getByText('Trading open', { exact: true }).waitFor();
  await chooseWallet('bob');
  await operation('buy');
  await page.getByLabel('Settlement asset').selectOption('SOL');
  await run('buy', 16, '1');
  await run('sell', 17, '25');
  await context.close();
  await launch('market');
  await openMarket();
  await metric('Current stock mark', '80 AF-USDC · drawdown');
  await metric('Vault status', 'Closed');
  await metric('Realized P&L', '20 AF-USDC');
  await chooseStrategy('TSLA');
  await metric('Vault status', 'Closed');
  await metric('Realized P&L', '−20 AF-USDC');
  await context.close();
}

// Build a version-one cash-Vault checkpoint. Its deposit instruction had nine accounts.
// The database upgrade is the only test that seeds storage; all new settlements use the form.
function legacyBook() {
  let state = initialMarket();
  const receipts = [];
  for (const [action, amount] of [
    ['claim', '1'],
    ['mint', '20'],
    ['deposit', '12'],
  ]) {
    const order = { action, amount, wallet: 'alice', strategy: 'TSLA', settlement: 'AF-USDC' };
    const { state: next, instructions, outputRaw, outputAsset } = applyOrder(state, order);
    if (action === 'deposit') instructions[0].keys = instructions[0].keys.slice(0, 9);
    receipts.unshift({ sequence: receipts.length + 1, order, instructions, outputRaw, outputAsset });
    state = next;
  }
  for (const strategy of ['AMZN', 'TSLA']) {
    state.balances.delete(accountOf(stockReserve(strategy), 'AF-USDC'));
    state.balances.delete(accountOf(stockReserve(strategy), stockAsset(strategy)));
  }
  return {
    revision: 3,
    receipts,
    balances: [...state.balances].map(([k, v]) => [k, String(v)]),
    claimed: [accounts.alice],
  };
}
async function seedOldBook(book, invalid) {
  await page.route('**/v1-fixture', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' }),
  );
  await page.goto(base + '/v1-fixture');
  await page.evaluate(
    ({ book, invalid }) =>
      new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open('alphaforge-solana-local-v1', 1);
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore('market');
          const state = {
            balances: new Map(book.balances.map(([k, v]) => [k, BigInt(v)])),
            claimed: new Set(book.claimed),
          };
          if (invalid) state.frame = 'regular'; // An incomplete migration must abort.
          store.put({ revision: book.revision, receipts: book.receipts, state }, 'book');
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
    { book, invalid },
  );
}
async function checkMigration() {
  const old = legacyBook();
  await launch('v1');
  await seedOldBook(old, false);
  const olderTab = page;
  await olderTab.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open('alphaforge-solana-local-v1', 1);
        request.onsuccess = () => {
          globalThis.olderLedger = request.result;
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
  );
  page = await context.newPage();
  await page.goto(base + '/');
  await status('Close older market tabs');
  await olderTab.close();
  await page.getByRole('heading', { name: 'Strategy market' }).waitFor();
  await chooseStrategy('TSLA');
  await metric('Locked PASS', '12 TSLA PASS');
  await metric('Vault cash', '12 AF-USDC');
  await metric('TSLA PASS available', '8');
  await metric('AF-USDC balance', '978');
  await blocked('claim', 'already claimed');
  const receipt = page.locator('details').first();
  await receipt.locator('summary').click();
  assert.deepEqual(JSON.parse(await receipt.locator('pre').innerText()), old.receipts[0].instructions);
  await context.close();
  await launch('v1');
  await openMarket();
  await chooseStrategy('TSLA');
  await run('stockBuy', 4, '12');
  await run('stockSell', 5, '0.06');
  await run('withdraw', 6, '12');
  await metric('TSLA PASS available', '20');
  await metric('AF-USDC balance', '990');
  await context.close();
  await launch('invalid-v1');
  await seedOldBook(old, true);
  await page.goto(base + '/');
  await status('original ledger was preserved');
  assert.equal(await ticket().count(), 0);
  assert.equal(
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = globalThis.indexedDB.open('alphaforge-solana-local-v1', 1);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction('market').objectStore('market').get('book');
            read.onsuccess = () => {
              db.close();
              resolve(
                read.result.state.frame === 'regular' &&
                  !read.result.state.vaults &&
                  read.result.revision === 3,
              );
            };
            read.onerror = () => reject(read.error);
          };
          request.onerror = () => reject(request.error);
        }),
    ),
    true,
  );
}
try {
  await new Promise((yes, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', yes);
  });
  base = 'http://127.0.0.1:' + server.address().port;
  await checkMarket();
  await checkMigration();
  assert.deepEqual(errors, []);
  console.log(
    'Chrome passed: PASS market, simulator failure and frame mismatch, stale tabs, two stock positions, executor limits and revocation, profit and loss exits, full browser restart, v1 cash Vault migration and failed migration rollback.',
  );
} finally {
  await context?.close();
  if (server.listening) await new Promise((done) => server.close(done));
  await rm(profiles, { recursive: true, force: true });
}
