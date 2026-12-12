import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { verifyInstallation } from '../coverage/toolchain.mjs';
import { checkWorkshop } from './check-workshop.mjs';
import { multichainServer } from './preview.mjs';

const root = resolve(import.meta.dirname, '../..');
const driver = join(root, '.checks/solana-browser/package');
const lock = JSON.parse(await readFile(join(root, 'planning/coverage-toolchain.lock.json'), 'utf8'));
verifyInstallation(driver, lock.browser.installedFiles);
const { chromium } = await import(pathToFileURL(join(driver, 'index.mjs')).href);
const directory = await mkdtemp(join(tmpdir(), 'alphaforge-portfolio-'));
const server = multichainServer(join(directory, 'ledger.sqlite'));
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = origin + '/api/portfolio';
  const read = async () => (await fetch(api)).json();
  const send = (body) =>
    fetch(api + '/orders', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const errors = [];
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push('unexpected external request');
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(20000);
  await page.goto(origin + '/multichain.html');
  const click = (id) => page.getByTestId(id).click();
  const submit = async () => {
    const response = page.waitForResponse((r) => r.url() === api + '/orders');
    await click('submit');
    const result = await response;
    assert.equal(result.status(), 200);
    const receipt = await result.json();
    // Wait for the browser to confirm the receipt and update the ledger
    // before navigating away. A network response can precede journal cleanup.
    await page.getByTestId('order-' + receipt.id).waitFor({ state: 'attached' });
    await page.locator('[data-testid="amount"]:enabled').waitFor();
    return receipt;
  };
  assert.equal(await page.getByTestId('capacity').innerText(), '150');
  await click('bind-wallet');
  await click('network-solana');
  await click('bind-solana:bob');
  await click('bind-done');
  await click('select-bsc:bob');
  await page.reload();
  await page.getByTestId('wallet-solana:bob').waitFor();
  assert.equal(await page.getByTestId('select-bsc:bob').isChecked(), false);
  // Let the real service finish the deposit, then drop only its HTTP reply.
  // Reload must preserve the journal without sending a second order.
  const posts = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === api + '/orders') posts.push(r.postDataJSON());
  });
  await page.route(
    api + '/orders',
    async (route) => {
      const original = await route.fetch({ timeout: 60000 });
      assert.equal(original.status(), 200);
      await route.abort('failed');
    },
    { times: 1 },
  );
  await click('submit');
  await page.getByTestId('recover-order').waitFor({ timeout: 60000 });
  const committed = await read();
  assert.equal(committed.orders.length, 1);
  assert.equal(committed.orders[0].id, posts[0].id);
  await page.reload();
  await page.getByTestId('recover-order').waitFor();
  assert.equal(posts.length, 1);
  assert.equal(await page.locator('[data-testid="submit"]:enabled').count(), 0);
  const reply = page.waitForResponse((r) => r.url() === api + '/orders');
  await click('recover-order');
  const response = await reply;
  assert.equal(response.status(), 200);
  const deposit = await response.json();
  await page.getByTestId('recover-order').waitFor({ state: 'hidden' });
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.deepEqual(deposit, committed.orders[0]);
  assert.deepEqual(await read(), committed);
  console.log(
    'Chrome: reply lost after settlement, reload, explicit replay with the same ID and one debit PASS',
  );
  assert.deepEqual(
    deposit.legs.map((l) => [l.key, l.raw, l.status, l.proof.engine]),
    [
      ['bsc:alice', 100000000, 'settled', 'Forge EVM'],
      ['solana:bob', 20000000, 'settled', 'LiteSVM'],
    ],
  );
  await click('withdraw');
  await page.getByTestId('amount').fill('120');
  const back = await submit();
  assert.deepEqual(
    back.legs.map((l) => l.raw),
    [100000000, 20000000],
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId('wallet-solana:bob').waitFor();
  assert.ok(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
  );
  assert.deepEqual(errors, []);
  console.log('Chrome: bind, persist, BSC 100 + Solana 20, withdraw, mobile layout PASS');
  const all = ['bsc', 'xlayer', 'solana', 'ethereum', 'hyperevm', 'robinhood'];
  const keys = all.map((n) => n + ':alice');
  const expected = keys.map((key) => ({ key, raw: 100000000 }));
  const body = { id: randomUUID(), strategy: 'AMZN', side: 'deposit', amount: '600', keys, expected };
  const competing = await Promise.all([send(body), send({ ...body, id: randomUUID() })]);
  assert.deepEqual(competing.map((r) => r.status).sort(), [200, 409]);
  const winner = await competing.find((r) => r.ok).json();
  assert.equal(winner.legs.length, 6);
  for (const [i, leg] of winner.legs.entries()) {
    assert.equal(leg.status, 'settled');
    assert.equal(leg.key, keys[i]);
    assert.equal(leg.proof.engine, i === 2 ? 'LiteSVM' : 'Forge EVM');
    assert.ok(leg.proof.units > 0);
  }
  assert.deepEqual(await (await send({ ...body, id: winner.id })).json(), winner);
  assert.equal((await send({ ...body, id: randomUUID(), strategy: 'TSLA' })).status, 409);
  const withdrawal = await send({ ...body, id: randomUUID(), side: 'withdraw' });
  assert.equal(withdrawal.status, 200);
  const ledger = await read();
  assert.equal(ledger.orders.length, 4);
  for (const w of ledger.wallets) {
    assert.equal(w.cash, w.initialRaw);
    assert.equal(w.reserved + w.locked.TSLA + w.locked.AMZN, 0);
    assert.deepEqual(w.pass, { TSLA: w.initialRaw, AMZN: w.initialRaw });
  }
  console.log('Six-network VM deposits and withdrawals, contention, replay, 18-wallet reconciliation PASS');
  await checkWorkshop(page, origin, submit);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
