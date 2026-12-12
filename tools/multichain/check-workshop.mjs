import assert from 'node:assert/strict';

export async function checkWorkshop(page, origin, submit) {
  const field = (id) => page.getByTestId(id);
  const text = async (id, expected) => {
    await page.waitForFunction(
      ([key, value]) =>
        globalThis.document.querySelector('[data-testid="' + key + '"]')?.textContent === value,
      [id, expected],
    );
  };
  const click = (id) => field(id).click();
  const place = async (action, amount, frame) => {
    await field('desk-action').selectOption(action);
    if (amount) await field('desk-amount').fill(amount);
    if (frame) await field('desk-frame').selectOption(frame);
    await click('desk-quote');
    await field('desk-confirm').or(field('desk-error')).first().waitFor();
    if (await field('desk-error').isVisible()) assert.fail(await field('desk-error').innerText());
    const reply = page.waitForResponse((r) => r.url() === origin + '/api/desk/orders', { timeout: 60000 });
    await click('desk-confirm');
    const response = await reply;
    const receipt = await response.json();
    assert.equal(response.status(), 200, JSON.stringify(receipt));
    assert.equal(receipt.request.action, action);
    await field('desk-record-' + receipt.request.id).waitFor({ state: 'attached' });
    return receipt;
  };
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(origin + '/');
  await field('open-funds').waitFor();
  await page.locator('#nav-links [data-nav=market]').click();
  await field('desk-market').waitFor();
  await click('desk-trade-TSLA');
  await field('desk-wallet').selectOption('bsc:alice');
  await text('desk-cash', '100');
  await place('claim');
  await text('desk-cash', '1100');
  await place('mint', '40');
  await text('desk-pass-TSLA', '140');
  await text('desk-cash', '1080');
  await field('desk-chart').locator('svg').waitFor();
  await click('desk-vault-TSLA');
  await field('amount').fill('120');
  const deposit = await submit();
  assert.deepEqual(
    deposit.legs.map((l) => [l.key, l.raw]),
    [['bsc:alice', 120000000]],
  );
  await click('go-trade');
  await text('desk-pass-TSLA', '20');
  await place('stockBuy', '100');
  await place('stockSell', '0.5', 'rally');
  await text('desk-pnl-TSLA', '20');
  await click('desk-strategy-AMZN');
  await page.waitForURL('**/#/trade/amzn');
  await place('buy', '5');
  await place('sell', '1');
  await page.goto(origin + '/#/account/trades');
  await text('desk-pnl-TSLA', '20');
  assert.equal(await field('desk-history').locator('details').count(), 6);
  await page.locator('.account-tabs a[href="#/account/passes"]').click();
  await page.locator('.account-tabs a[href="#/account/trades"]').click();
  await field('desk-account').waitFor();
  for (const route of ['forum', 'rankings', 'trade/tsla']) {
    await page.goto(origin + '/#/' + route);
    await page.locator('#main h1').first().waitFor({ state: 'attached' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await field('desk-ticket').waitFor();
  await page.locator('[data-local-order]').click();
  assert.ok(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
  );
  console.log(
    'Chrome: home, market, mint, shared Vault, stock P&L, AMZN swaps, positions, community and mobile order entry PASS',
  );
  const before = await (await fetch(origin + '/api/desk')).json();
  await click('open-research');
  await page.waitForURL('**/research.html#/market');
  await page.locator('[data-save="trend"]').first().waitFor();
  await page.goto(origin + '/research.html#/trade/trend');
  await page.locator('[data-v3-chart="price"]').waitFor();
  await page.locator('[data-save="trend"]').first().click();
  await page.reload();
  await page.locator('[data-v3-chart="price"]').waitFor();
  assert.ok(await page.evaluate(() => globalThis.window.AF.store.read().favorites.includes('trend')));
  await page.goto(origin + '/research.html#/account/trades');
  await page.locator('[data-wallet-account="research"] #exchange-cash').waitFor();
  assert.match(await page.locator('#exchange-cash').innerText(), /^10,?000(?:\.00)?$/);
  assert.equal(await page.locator('[data-chain-connect],[data-wallet-choice]').count(), 0);
  await page.locator('.topline a[href="/#/market"]').click();
  await field('desk-market').waitFor();
  assert.ok(await page.evaluate(() => !globalThis.window.AF.store.read().favorites.includes('trend')));
  assert.deepEqual(await (await fetch(origin + '/api/desk')).json(), before);
  await page.goto(origin + '/#/trade/pairs');
  await page.locator('[data-v3-chart="price"][data-strategy=pairs]').waitFor();
  assert.equal(page.url(), origin + '/research.html#/trade/pairs');
  await page.locator('.topline a[href="/"]').click();
  await field('open-funds').waitFor();
  console.log('Chrome: original research catalogue, deep links, bookmarks and isolated balances PASS');
  const statuses = await page.evaluate(async () => {
    const session = await fetch('/api/demo/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-quantpass-demo': '1' },
      body: JSON.stringify({ user: 'alice' }),
    });
    return [
      session.status,
      (await fetch('/api/v1/reference-paper')).status,
      (await fetch('/api/health')).status,
    ];
  });
  assert.deepEqual(statuses, [200, 200, 200]);
  for (const file of ['automata', 'reference-paper', 'solana']) {
    const response = await page.goto(origin + '/' + file + '.html');
    assert.equal(response.status(), 200);
    await page.locator('main').first().waitFor();
  }
  for (const file of ['testnet', 'deployment'])
    assert.equal((await fetch(origin + '/' + file + '.html')).status, 404);
  console.log('Chrome: isolated demo session, reference paper, Automata and Solana, restricted preview PASS');
}
