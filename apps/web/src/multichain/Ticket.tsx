import { useState } from 'react';
import type { Side, Strategy, WalletView } from '../../../../packages/multichain/src/portfolio.ts';
import type { Draft } from './recovery.ts';
import { action, amountOf, capacity, preview } from './model.ts';
import { chainName, Icon } from './marks.tsx';

interface TicketProps {
  rows: WalletView[];
  selected: string[];
  strategy: Strategy;
  changeStrategy: (next: Strategy) => void;
  send: (order: Draft) => Promise<boolean>;
  busy: boolean;
  locked: boolean;
  notice: string;
  clearNotice: () => void;
}

// Remount on a user's edit. A background change to the same intent needs a fresh review.
function Confirm({
  signature,
  disabled,
  submit,
  label,
}: {
  signature: string;
  disabled: boolean;
  submit: () => void;
  label: string;
}) {
  const [reviewed, setReviewed] = useState(signature);
  if (!disabled && signature !== reviewed) {
    return (
      <button className="primary review" data-testid="review" onClick={() => setReviewed(signature)}>
        额度已变动，重新核对拆分
      </button>
    );
  }
  return (
    <button data-testid="submit" className="primary" disabled={disabled} onClick={submit}>
      {label}
    </button>
  );
}

export function Ticket({
  rows,
  selected,
  strategy,
  changeStrategy,
  busy,
  locked,
  send,
  notice,
  clearNotice,
}: TicketProps) {
  const [side, setSide] = useState<Side>('deposit');
  const [amount, setAmount] = useState(locked ? '' : '120');
  const draft = { side, strategy, amount, keys: selected };
  const { limit, expected, remaining, error } = preview(rows, { ...draft, id: 'preview' });
  const deposit = side === 'deposit';
  const verb = action[side];
  function edit(value: string) {
    setAmount(value);
    clearNotice();
  }
  async function submit() {
    if (busy || !expected) return;
    if (await send({ ...draft, expected })) setAmount('');
  }

  return (
    <section id="ticket" className="panel ticket" aria-label="Vault 存取">
      <div className="between">
        <h2>
          <Icon name="vault" />
          Vault 存取
        </h2>
        <small>
          <Icon name="split" />
          自动拆单
        </small>
      </div>
      <div className="sides">
        {(['deposit', 'withdraw'] as const).map((value) => (
          <button
            key={value}
            data-testid={value}
            aria-pressed={value === side}
            disabled={busy}
            onClick={() => {
              setSide(value);
              clearNotice();
            }}
          >
            <Icon name={value === 'deposit' ? 'in' : 'out'} />
            {action[value]}
          </button>
        ))}
      </div>
      <h3>策略</h3>
      <div className="strategies">
        {(['TSLA', 'AMZN'] as const).map((name) => (
          <button
            key={name}
            data-testid={'strategy-' + name}
            aria-pressed={strategy === name}
            disabled={busy}
            onClick={() => changeStrategy(name)}
          >
            <span className={name} aria-hidden="true">
              {name === 'TSLA' ? 'T' : 'a'}
            </span>
            {name}
            {strategy === name && <Icon name="check" />}
          </button>
        ))}
      </div>
      <div className="between amount-heading">
        <label htmlFor="amount">{verb}金额</label>
        <small>
          可{verb} <b data-testid="capacity">{amountOf(limit)}</b>
        </small>
      </div>
      <div className="amount">
        <input
          id="amount"
          data-testid="amount"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          maxLength={24}
          placeholder="0.00"
          disabled={busy}
          value={amount}
          onChange={(event) => edit(event.target.value)}
          aria-describedby="allocation"
        />
        <strong>AF-USDC</strong>
        <button
          className="text-button"
          data-testid="max"
          disabled={busy || !limit}
          onClick={() => edit(amountOf(limit))}
        >
          全部
        </button>
      </div>
      <div id="allocation" data-testid="preview">
        <div className="between">
          <h3>拆分预览{expected && <small> · {expected.length} 笔</small>}</h3>
          {remaining !== undefined && (
            <small>
              剩余可{verb} <b data-testid="remaining">{amountOf(remaining)}</b>
            </small>
          )}
        </div>
        {error ? (
          <p className="reason">{error}</p>
        ) : (
          <>
            <div className="splits">
              {expected?.map(({ key, raw }) => {
                const row = rows.find((r) => r.key === key)!;
                const available = capacity(row, side, strategy);
                return (
                  <div className="split" data-testid={'split-' + key} key={key}>
                    <span>
                      {row.name} <small>{chainName[row.network]}</small>
                    </span>
                    <b>{amountOf(raw)}</b>
                    <small>余 {amountOf(available - raw)}</small>
                    <progress aria-label={row.name + ' 额度占比'} value={raw} max={available} />
                  </div>
                );
              })}
            </div>
            <p className="note">
              {deposit
                ? '按可存额度从高到低拆分，每存入 1 AF-USDC 锁定 1 PASS。'
                : '按可取本金从高到低拆分，结算后现金与 PASS 才可用。'}
            </p>
          </>
        )}
      </div>
      <Confirm
        key={JSON.stringify(draft)}
        signature={JSON.stringify([expected, remaining])}
        disabled={!expected || busy}
        submit={submit}
        label={
          locked
            ? '新订单已暂停'
            : busy
              ? '等待账本更新…'
              : '确认' + verb + (expected ? ' ' + amount + ' AF-USDC' : '')
        }
      />
      {notice && (
        <p className="feedback" data-testid="notice" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
