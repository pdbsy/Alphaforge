import { createRoot, type Root } from 'react-dom/client';
import { Desk } from './Desk.tsx';
import type { Strategy } from '../../../../packages/multichain/src/types.ts';
import './workshop.css';

type Section = 'trade' | 'account' | 'market';
function slot(section: Section, strategy: Strategy = 'TSLA') {
  return `<div data-local-section="${section}" data-strategy="${strategy}"></div>`;
}

export function installWorkshop(host: Window['AF']) {
  document.body.classList.add('af-workshop');
  if (location.hash === '#directory') history.replaceState(null, '', '/#/market');
  const line = document.querySelector('.topline');
  if (line)
    line.innerHTML = `<span>ALPHAFORGE <span class="long-label">/ 六链本地模拟</span></span>
    <nav aria-label="应用" class="workbench-links">
      <a data-testid="open-funds" href="/multichain.html">多链钱包 &amp; Vault</a>
      <a data-testid="open-research" href="/research.html#/market">策略研究</a><a href="/automata.html">量化策略</a><a href="/reference-paper.html">模拟盘</a>
      <a href="/solana.html">Solana</a>
    </nav>`;
  const footer = document.querySelector('.footer-bottom > span');
  if (footer) footer.textContent = '六链本地模拟 · 无真实资金';
  const market = host.pages.market,
    trade = host.pages.trade,
    account = host.pages.account;
  host.pages.market = () =>
    `<div class="wrap workshop-market">${slot('market')}
      <aside class="research-link"><div><b>六种策略研究</b><p>趋势 · 多因子 · 均值回归 · 轮动 · 突破 · 配对交易</p></div>
      <a href="/research.html#/market" class="text-link">查看策略和模拟行情 ↗</a></aside>
    </div>` + market();
  let redirected = false;
  host.pages.trade = (id) => {
    const strategy = id.toUpperCase();
    if (['trend', 'factor', 'mean', 'rotate', 'breakout', 'pairs'].includes(id)) {
      if (!redirected) {
        redirected = true;
        location.replace('/research.html#/trade/' + id);
      }
      return '<div class="wrap">正在打开策略研究…</div>';
    }
    if (strategy !== 'TSLA' && strategy !== 'AMZN') return trade(id);
    const template = document.createElement('template');
    template.innerHTML = trade(id);
    const root = template.content;
    // Keep the original strategy identity, research, discussion, bookmarks and
    // access notes. The local desk owns all balance-changing controls and data.
    root.querySelector('.market-facts')?.remove();
    const layout = root.querySelector('.terminal-layout');
    if (!layout) return '<div class="wrap">' + slot('trade', strategy) + '</div>' + template.innerHTML;
    const dock = root.querySelector('.mobile-order-dock');
    if (dock)
      dock.innerHTML = `<a href="/multichain.html?strategy=${strategy}#ticket" class="text-link">${strategy} · Vault 存取</a><button type="button" class="primary-btn" data-local-order>交易下单 ↗</button>`;
    const details = root.querySelector('.trade-lower');
    const container = document.createElement('div');
    container.className = 'workshop-strategy';
    container.innerHTML = slot('trade', strategy);
    if (details) {
      const history = details.querySelector('button[data-trade-tab="fills"]');
      if (history) {
        history.removeAttribute('data-trade-tab');
        history.setAttribute('data-local-history', '');
        history.setAttribute('type', 'button');
      }
      container.append(details);
    }
    layout.replaceWith(container);
    return template.innerHTML;
  };
  host.pages.account = (tab) => {
    const original = account(tab);
    const template = document.createElement('template');
    template.innerHTML = original;
    const tabs = template.content.querySelector('.account-tabs');
    if (!tabs) return '<div class="wrap">' + slot('account') + '</div>' + original;
    for (const link of tabs.querySelectorAll('a')) {
      if (link.hash === '#/account/funds') link.href = '/multichain.html';
    }
    const positions =
      tabs.querySelector<HTMLAnchorElement>('a[href="#/account/trades"]') ?? document.createElement('a');
    positions.href = '#/account/trades';
    positions.textContent = '多链持仓';
    tabs.prepend(positions);
    if (!['settings', 'notes', 'saved', 'passes'].includes(tab)) {
      for (const link of tabs.querySelectorAll('a')) {
        link.classList.toggle('active', link === positions);
        link.removeAttribute('aria-current');
      }
      positions.setAttribute('aria-current', 'page');
      const symbol = location.hash.split('/')[3]?.toUpperCase();
      while (tabs.nextSibling) tabs.nextSibling.remove();
      const local = document.createElement('div');
      if (tabs.classList.contains('wrap')) local.className = 'wrap';
      local.innerHTML = slot('account', symbol === 'AMZN' ? 'AMZN' : 'TSLA');
      tabs.after(local);
    }
    return template.innerHTML;
  };
  const main = document.getElementById('main')!;
  main.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-local-history]')) {
      main.querySelector('[data-testid=desk-history]')?.scrollIntoView({ block: 'center' });
    }
    if (event.target instanceof Element && event.target.closest('[data-local-order]')) {
      const ticket = main.querySelector<HTMLElement>('[data-testid=desk-ticket]');
      ticket?.scrollIntoView({ block: 'center' });
      ticket?.querySelector('select')?.focus({ preventScroll: true });
    }
  });
  let root: Root | undefined;
  let mounted: HTMLElement | null = null;
  const sync = () => {
    const node = main.querySelector<HTMLElement>('[data-local-section]');
    if (node === mounted) return;
    root?.unmount();
    root = undefined;
    mounted = node;
    if (!node) return;
    const section = node.dataset.localSection as Section;
    const strategy = node.dataset.strategy as Strategy;
    root = createRoot(node);
    root.render(<Desk key={section + strategy} section={section} strategy={strategy} />);
  };
  new MutationObserver(sync).observe(main, { childList: true });
  host.app.render({ preserve: true });
  sync();
}
