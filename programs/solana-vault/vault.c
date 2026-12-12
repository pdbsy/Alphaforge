/* Local strategy Vault. All amounts except timestamps, versions and bps are six-decimal base units.
 * Custody, grant and cost state are preinitialized locally under the program's PDA addresses. */
#include <sol/cpi.h>
#include <sol/deserialize.h>
#include "fixture_mints.h"

enum {
    USER,
    VAULT,
    CASH_MINT,
    PASS_MINT,
    USER_CASH,
    USER_PASS,
    VAULT_CASH,
    VAULT_PASS,
    TOKEN,
    STOCK_MINT,
    VAULT_STOCK,
    STATE,
    RESERVE,
    RESERVE_CASH,
    RESERVE_STOCK,
    FEED,
    ACTOR,
    TRADE_ACCOUNTS
};
enum { DEPOSIT, WITHDRAW, BUY, SELL, CLOSE, GRANT, REVOKE };
enum {
    VERSION = 0,
    COST = 8,
    REALIZED = 16,
    BOUGHT = 24,
    EXPIRY = 32,
    ORDER_LIMIT = 40,
    TOTAL_LIMIT = 48,
    BPS = 56,
    DELEGATE = 64,
    CLOSED = 96,
    CASH_KEY = 97,
    PASS_KEY = 129,
    STOCK_KEY = 161,
    STATE_SIZE = 193
};
enum {
    PRICE = 0,
    OBSERVED = 8,
    OPEN = 16,
    END = 24,
    CALENDAR = 32,
    RESERVE_CASH_KEY = 40,
    RESERVE_STOCK_KEY = 72,
    FEED_SIZE = 104
};
enum { SCALE = 1000000, MAX_BPS = 500, MAX_AGE = 60 };

/* sol_get_clock_sysvar writes Solana's 40-byte Clock sysvar (repr(C)), available without a clock meta. */
extern uint64_t sol_get_clock_sysvar(void *clock);
typedef struct {
    uint64_t slot;
    int64_t epoch_start_timestamp;
    uint64_t epoch, leader_schedule_epoch;
    int64_t unix_timestamp;
} Clock;
static_assert(sizeof(Clock) == 40, "Clock ABI");

static uint64_t read64(const uint8_t *p) {
    uint64_t n = 0;
    for (unsigned i = 0; i < 8; i++)
        n |= ((uint64_t)p[i]) << (8 * i);
    return n;
}
static void write64(uint8_t *p, uint64_t n) {
    for (unsigned i = 0; i < 8; i++)
        p[i] = n >> (8 * i);
}
static bool same(const SolPubkey *a, const SolPubkey *b) { return SolPubkey_same(a, b); }
static bool match_bytes(const SolPubkey *key, const uint8_t *bytes) {
    for (unsigned i = 0; i < 32; i++)
        if (key->x[i] != bytes[i])
            return false;
    return true;
}
static bool stored_account(const SolAccountInfo *a, const SolPubkey *program, unsigned size) {
    return same(a->owner, program) && a->data_len == size && !a->executable;
}
static bool token_account(const SolAccountInfo *a, const SolPubkey *mint, const SolPubkey *owner) {
    return a->is_writable && same(a->owner, &TOKEN_ID) && a->data_len == 165 && a->data[108] == 1 &&
           match_bytes(mint, a->data) && match_bytes(owner, a->data + 32);
}
static bool custody(const SolAccountInfo *a, const SolPubkey *mint, const SolPubkey *authority,
                    const uint8_t *key) {
    if (!token_account(a, mint, authority) || !match_bytes(a->key, key))
        return false;
    /* No SPL delegate or external close authority. */
    for (unsigned i = 0; i < 4; i++)
        if (a->data[72 + i] || a->data[129 + i])
            return false;
    return true;
}
static uint64_t balance(const SolAccountInfo *a) { return read64(a->data + 64); }

/* floor(a*b/d) with a full 128-bit numerator; SBF does not have native wide division. */
static bool mul_div(uint64_t a, uint64_t b, uint64_t d, uint64_t *q) {
    if (!d)
        return false;
    if ((a | b) <= UINT32_MAX) {
        *q = (a * b) / d;
        return true;
    }
    uint64_t x = (uint32_t)a, y = (uint32_t)b, ax = a >> 32, by = b >> 32;
    uint64_t xy = x * y, middle = ax * y + (xy >> 32);
    uint64_t cross = x * by + (uint32_t)middle;
    uint64_t remainder = ax * by + (middle >> 32) + (cross >> 32);
    uint64_t low = (cross << 32) | (uint32_t)xy;
    if (remainder >= d)
        return false;
    uint64_t quotient = 0;
    for (unsigned i = 0; i < 64; i++) {
        bool carry = remainder >> 63;
        remainder = (remainder << 1) | (low >> 63);
        low <<= 1;
        quotient <<= 1;
        if (carry || remainder >= d) {
            remainder -= d;
            quotient |= 1;
        }
    }
    *q = quotient;
    return true;
}
/* Add proceeds minus exited cost to a signed PnL without overflowing signed arithmetic. */
static bool realized_after(uint64_t before, uint64_t proceeds, uint64_t exited, uint64_t *after) {
    uint64_t sign = 1UL << 63;
    uint64_t biased = before ^ sign;
    if (proceeds >= exited) {
        uint64_t delta = proceeds - exited;
        if (delta > UINT64_MAX - biased)
            return false;
        biased += delta;
    } else {
        uint64_t delta = exited - proceeds;
        if (delta > biased)
            return false;
        biased -= delta;
    }
    *after = biased ^ sign;
    return true;
}
static bool derive(const SolSignerSeed *parts, unsigned length, const SolPubkey *program,
                   const SolPubkey *expected, uint8_t *bump) {
    SolPubkey key;
    return sol_try_find_program_address(parts, length, program, &key, bump) == SUCCESS &&
           same(&key, expected);
}
typedef struct {
    SolAccountInfo *a;
    uint64_t count;
    SolSignerSeeds vault_signer;
} Context;
static uint64_t transfer(Context *c, int from, int to, int mint, int authority, uint64_t amount,
                         const SolSignerSeeds *signer) {
    if (!amount)
        return SUCCESS;
    SolAccountInfo *a = c->a;
    uint8_t data[10] = {12};
    write64(data + 1, amount);
    data[9] = 6;
    SolAccountMeta keys[] = {{a[from].key, true, false},
                             {a[mint].key, false, false},
                             {a[to].key, true, false},
                             {a[authority].key, false, true}};
    SolInstruction ix = {a[TOKEN].key, keys, 4, data, sizeof(data)};
    return sol_invoke_signed(&ix, a, c->count, signer, signer ? 1 : 0);
}
static void clear_grant(uint8_t *state) {
    for (unsigned i = BOUGHT; i < CLOSED; i++)
        state[i] = 0;
}
static uint64_t cash_operation(Context *c, uint8_t op, uint64_t amount) {
    SolAccountInfo *a = c->a;
    uint8_t *state = a[STATE].data;
    bool deposit = op == DEPOSIT;
    uint64_t cash = balance(&a[VAULT_CASH]), principal = balance(&a[VAULT_PASS]), released = amount;
    if (op == CLOSE) {
        if (amount || balance(&a[VAULT_STOCK]))
            return ERROR_INVALID_ARGUMENT;
        amount = cash;
        released = principal;
    } else if (!amount)
        return ERROR_INVALID_INSTRUCTION_DATA;
    else if (!deposit) {
        if (amount > cash)
            return ERROR_INSUFFICIENT_FUNDS;
        uint64_t profit = cash > principal ? cash - principal : 0;
        released = amount > profit ? amount - profit : 0;
        if (released && balance(&a[VAULT_STOCK]))
            return ERROR_INVALID_ARGUMENT;
    }
    const SolSignerSeeds *seeds = deposit ? NULL : &c->vault_signer;
    int authority = deposit ? USER : VAULT;
    uint64_t err = transfer(c, deposit ? USER_CASH : VAULT_CASH, deposit ? VAULT_CASH : USER_CASH, CASH_MINT,
                            authority, amount, seeds);
    if (!err)
        err = transfer(c, deposit ? USER_PASS : VAULT_PASS, deposit ? VAULT_PASS : USER_PASS, PASS_MINT,
                       authority, released, seeds);
    if (!err && op == CLOSE) {
        clear_grant(state);
        state[CLOSED] = 1;
    }
    return err;
}
static uint64_t configure(Context *c, const uint8_t *data, uint64_t now) {
    SolAccountInfo *a = c->a;
    const SolPubkey *executor = a[RESERVE].key; /* grant's single extra account */
    uint64_t expiry = read64(data + 1), limit = read64(data + 9), total = read64(data + 17),
             bps = read64(data + 25);
    SolPubkey zero = {{0}};
    if (same(executor, a[USER].key) || same(executor, &zero) || expiry <= now || !limit || !total ||
        bps > MAX_BPS)
        return ERROR_INVALID_ARGUMENT;
    uint8_t *state = a[STATE].data;
    write64(state + BOUGHT, 0);
    write64(state + EXPIRY, expiry);
    write64(state + ORDER_LIMIT, limit);
    write64(state + TOTAL_LIMIT, total);
    write64(state + BPS, bps);
    for (unsigned i = 0; i < 32; i++)
        state[DELEGATE + i] = executor->x[i];
    return SUCCESS;
}
static bool fresh(uint64_t at, uint64_t now) { return at && at <= now && now - at <= MAX_AGE; }

static uint64_t stock_operation(Context *c, const SolPubkey *program, const uint8_t *data, uint64_t now) {
    SolAccountInfo *a = c->a;
    bool buy = data[0] == BUY;
    uint8_t *state = a[STATE].data;
    uint64_t input = read64(data + 1), minimum = read64(data + 9), deadline = read64(data + 17);
    if (!a[ACTOR].is_signer || !input || !minimum || deadline < now ||
        read64(data + 25) != read64(state + VERSION))
        return ERROR_INVALID_ARGUMENT;
    bool owner = same(a[ACTOR].key, a[USER].key);
    if (!owner && (!match_bytes(a[ACTOR].key, state + DELEGATE) || read64(state + EXPIRY) <= now ||
                   read64(state + EXPIRY) < deadline))
        return ERROR_INVALID_ARGUMENT;
    uint8_t bump, feed_bump;
    SolSignerSeed venue[] = {{(const uint8_t *)"stock-reserve", 13}, {a[PASS_MINT].key->x, 32}, {&bump, 1}};
    SolSignerSeed feed[] = {{(const uint8_t *)"stock-feed", 10}, {a[PASS_MINT].key->x, 32}};
    if (!derive(venue, 2, program, a[RESERVE].key, &bump) ||
        !derive(feed, 2, program, a[FEED].key, &feed_bump) || !stored_account(&a[FEED], program, FEED_SIZE))
        return ERROR_INVALID_ACCOUNT_DATA;
    const uint8_t *market = a[FEED].data;
    if (!custody(&a[RESERVE_CASH], a[CASH_MINT].key, a[RESERVE].key, market + RESERVE_CASH_KEY) ||
        !custody(&a[RESERVE_STOCK], a[STOCK_MINT].key, a[RESERVE].key, market + RESERVE_STOCK_KEY))
        return ERROR_INVALID_ACCOUNT_DATA;
    uint64_t price = read64(market + PRICE), open = read64(market + OPEN), end = read64(market + END);
    if (!price || !fresh(read64(market + OBSERVED), now) || !fresh(read64(market + CALENDAR), now) ||
        open > now || end <= now || end - open > 8 * 3600)
        return ERROR_INVALID_ARGUMENT;
    uint64_t output, floor;
    if (!mul_div(input, buy ? SCALE : price, buy ? price : SCALE, &output))
        return ERROR_INVALID_ARGUMENT;
    uint64_t bps = owner ? MAX_BPS : read64(state + BPS);
    if (bps > MAX_BPS || !mul_div(output, 10000 - bps, 10000, &floor) || minimum < floor || minimum > output)
        return ERROR_INVALID_ARGUMENT;
    uint64_t bought = read64(state + BOUGHT), cost = read64(state + COST), pnl = read64(state + REALIZED);
    if (!owner && (buy ? input : output) > read64(state + ORDER_LIMIT))
        return ERROR_INVALID_ARGUMENT;
    if (buy) {
        if (UINT64_MAX - bought < input || UINT64_MAX - cost < input)
            return ERROR_INVALID_ARGUMENT;
        bought += input;
        if (!owner && bought > read64(state + TOTAL_LIMIT))
            return ERROR_INVALID_ARGUMENT;
        cost += input;
    } else {
        uint64_t units = balance(&a[VAULT_STOCK]), exited;
        if (input > units || !mul_div(cost, input, units, &exited) ||
            !realized_after(pnl, output, exited, &pnl))
            return ERROR_INVALID_ARGUMENT;
        cost -= exited;
    }
    SolSignerSeeds reserve_signer = {venue, 3};
    uint64_t err = transfer(c, buy ? VAULT_CASH : VAULT_STOCK, buy ? RESERVE_CASH : RESERVE_STOCK,
                            buy ? CASH_MINT : STOCK_MINT, VAULT, input, &c->vault_signer);
    if (!err)
        err = transfer(c, buy ? RESERVE_STOCK : RESERVE_CASH, buy ? VAULT_STOCK : VAULT_CASH,
                       buy ? STOCK_MINT : CASH_MINT, RESERVE, output, &reserve_signer);
    if (!err) {
        write64(state + BOUGHT, bought);
        write64(state + COST, cost);
        write64(state + REALIZED, pnl);
    }
    return err;
}
uint64_t entrypoint(const uint8_t *input) {
    SolAccountInfo a[TRADE_ACCOUNTS];
    SolParameters p = {.ka = a};
    if (!sol_deserialize(input, &p, TRADE_ACCOUNTS) || !p.data_len)
        return ERROR_INVALID_INSTRUCTION_DATA;
    uint8_t op = p.data[0];
    bool trade = op == BUY || op == SELL;
    unsigned count = trade ? TRADE_ACCOUNTS : (op == GRANT ? RESERVE + 1 : RESERVE);
    unsigned size = trade || op == GRANT ? 33 : (op == REVOKE ? 1 : 9);
    if (op > REVOKE || p.ka_num != count || p.data_len != size)
        return ERROR_INVALID_INSTRUCTION_DATA;
    if (!trade && !a[USER].is_signer)
        return ERROR_MISSING_REQUIRED_SIGNATURES;
    if (!a[TOKEN].executable || !same(a[TOKEN].key, &TOKEN_ID) || !same(a[CASH_MINT].key, &CASH_ID))
        return ERROR_INCORRECT_PROGRAM_ID;
    bool tsla = same(a[PASS_MINT].key, &TSLA_ID);
    if ((!tsla && !same(a[PASS_MINT].key, &AMZN_ID)) ||
        !same(a[STOCK_MINT].key, tsla ? &STOCK_TSLA_ID : &STOCK_AMZN_ID))
        return ERROR_INVALID_ARGUMENT;
    uint8_t bump, state_bump;
    SolSignerSeed vault[] = {
        {(const uint8_t *)"vault", 5}, {a[USER].key->x, 32}, {a[PASS_MINT].key->x, 32}, {&bump, 1}};
    SolSignerSeed state_address[] = {
        {(const uint8_t *)"vault-state", 11}, {a[USER].key->x, 32}, {a[PASS_MINT].key->x, 32}};
    if (!derive(vault, 3, p.program_id, a[VAULT].key, &bump) ||
        !derive(state_address, 3, p.program_id, a[STATE].key, &state_bump) || !a[STATE].is_writable ||
        !stored_account(&a[STATE], p.program_id, STATE_SIZE))
        return ERROR_INVALID_ACCOUNT_DATA;
    uint8_t *state = a[STATE].data;
    if (state[CLOSED] || read64(state + VERSION) == UINT64_MAX)
        return ERROR_INVALID_ARGUMENT;
    if (!token_account(&a[USER_CASH], a[CASH_MINT].key, a[USER].key) ||
        !token_account(&a[USER_PASS], a[PASS_MINT].key, a[USER].key) ||
        !custody(&a[VAULT_CASH], a[CASH_MINT].key, a[VAULT].key, state + CASH_KEY) ||
        !custody(&a[VAULT_PASS], a[PASS_MINT].key, a[VAULT].key, state + PASS_KEY) ||
        !custody(&a[VAULT_STOCK], a[STOCK_MINT].key, a[VAULT].key, state + STOCK_KEY))
        return ERROR_INVALID_ACCOUNT_DATA;
    Context c = {a, count, {vault, 4}};
    uint64_t err = SUCCESS;
    if (trade || op == GRANT) {
        Clock clock;
        if (sol_get_clock_sysvar(&clock) != SUCCESS || clock.unix_timestamp < 0)
            return ERROR_INVALID_ARGUMENT;
        err = trade ? stock_operation(&c, p.program_id, p.data, clock.unix_timestamp)
                    : configure(&c, p.data, clock.unix_timestamp);
    } else if (op == REVOKE)
        clear_grant(state);
    else
        err = cash_operation(&c, op, read64(p.data + 1));
    if (!err)
        write64(state + VERSION, read64(state + VERSION) + 1);
    return err;
}
