/* Local fixture market: claim(0), subscribe(1), buy(2), sell(3).
 * Wire data: opcode, SOL flag, input u64, quoted output u64, minimum output u64.
 * State: issued PASS u64, available native lamports u64, claim count u8, 100 public keys. */
#include <sol/cpi.h>
#include <sol/deserialize.h>
#include "fixture_mints.h"
#include "fixture_market.h"

enum { USER, AUTH, STATE, CASH, PASS, USER_CASH, USER_PASS, TOKEN, SYSTEM, EXTRA };
enum { CLAIM, MINT, BUY, SELL };
enum { STATE_SIZE = 17 + 100 * 32 };
#define PUBLIC_SUPPLY 500000000000UL
#define CREDIT 1000000000UL

static uint64_t read64(const uint8_t *p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; i++)
        v |= (uint64_t)p[i] << (8 * i);
    return v;
}
static void write64(uint8_t *p, uint64_t v) {
    for (int i = 0; i < 8; i++)
        p[i] = v >> (8 * i);
}
static bool same(const SolPubkey *a, const SolPubkey *b) { return SolPubkey_same(a, b); }
static bool token_account(const SolAccountInfo *a, const SolPubkey *mint, const SolPubkey *owner) {
    return a->is_writable && same(a->owner, &TOKEN_ID) && a->data_len == 165 && a->data[108] == 1 &&
           same((const SolPubkey *)a->data, mint) && same((const SolPubkey *)(a->data + 32), owner);
}
static bool reserve(const SolAccountInfo *a, const SolPubkey *key, const SolPubkey *mint,
                    const SolPubkey *owner) {
    return same(a->key, key) && token_account(a, mint, owner) && read64(a->data + 72) % (1UL << 32) == 0 &&
           read64(a->data + 129) % (1UL << 32) == 0;
}

typedef struct {
    SolAccountInfo *a;
    unsigned count;
    SolSignerSeeds signer;
} Context;

static uint64_t token_move(Context *c, int from, int to, int mint, int authority, uint64_t amount) {
    SolAccountInfo *a = c->a;
    uint8_t data[10] = {12}; /* classic SPL TransferChecked */
    write64(data + 1, amount);
    data[9] = 6;
    SolAccountMeta keys[] = {{a[from].key, true, false},
                             {a[mint].key, false, false},
                             {a[to].key, true, false},
                             {a[authority].key, false, true}};
    SolInstruction ix = {a[TOKEN].key, keys, 4, data, sizeof(data)};
    return sol_invoke_signed(&ix, a, c->count, &c->signer, authority == AUTH ? 1 : 0);
}
static uint64_t native_move(Context *c, int from, int to, uint64_t amount) {
    SolAccountInfo *a = c->a;
    uint8_t data[12] = {2}; /* SystemInstruction::Transfer */
    write64(data + 4, amount);
    SolAccountMeta keys[] = {{a[from].key, true, true}, {a[to].key, true, false}};
    SolInstruction ix = {a[SYSTEM].key, keys, 2, data, sizeof(data)};
    return sol_invoke_signed(&ix, a, c->count, &c->signer, from == AUTH ? 1 : 0);
}
static uint64_t claim(Context *c, uint64_t amount, uint64_t output) {
    SolAccountInfo *a = c->a;
    uint8_t *state = a[STATE].data;
    unsigned count = state[16];
    if (amount != CREDIT || output != CREDIT || count >= 100 ||
        !reserve(&a[EXTRA], &CLAIM_CASH_ID, &CASH_ID, a[AUTH].key))
        return ERROR_INVALID_ARGUMENT;
    for (unsigned i = 0; i < count; i++)
        if (same((const SolPubkey *)(state + 17 + 32 * i), a[USER].key))
            return ERROR_ACCOUNT_ALREADY_INITIALIZED;
    uint64_t err = token_move(c, EXTRA, USER_CASH, CASH, AUTH, CREDIT);
    if (err)
        return err;
    for (int i = 0; i < 32; i++)
        state[17 + 32 * count + i] = a[USER].key->x[i];
    state[16] = count + 1;
    return SUCCESS;
}
static uint64_t subscribe(Context *c, bool native, uint64_t amount, uint64_t output) {
    SolAccountInfo *a = c->a;
    uint64_t sold = read64(a[STATE].data);
    if (!same(a[PASS].key, &TSLA_ID) || !reserve(&a[EXTRA], &ISSUE_PASS_ID, &TSLA_ID, a[AUTH].key) ||
        sold > PUBLIC_SUPPLY || amount > PUBLIC_SUPPLY - sold || (amount & 1) || amount != output)
        return ERROR_INVALID_ARGUMENT;
    uint64_t price = amount / 2;
    uint64_t err;
    if (native) {
        if (!same(a[EXTRA + 1].key, &TREASURY_ID))
            return ERROR_INVALID_ACCOUNT_DATA;
        err = native_move(c, USER, EXTRA + 1, price * 10);
    } else {
        if (!same(a[EXTRA + 1].key, &TREASURY_CASH_ID) ||
            !token_account(&a[EXTRA + 1], &CASH_ID, &TREASURY_ID))
            return ERROR_INVALID_ACCOUNT_DATA;
        err = token_move(c, USER_CASH, EXTRA + 1, CASH, USER, price);
    }
    if (err)
        return err;
    err = token_move(c, EXTRA, USER_PASS, PASS, AUTH, amount);
    if (!err)
        write64(a[STATE].data, sold + amount);
    return err;
}

typedef struct {
    uint64_t hi, lo;
} Wide;

/* Multiply two u64s with 32-bit limbs; SBF has no native 128-bit arithmetic. */
static Wide multiply(uint64_t a, uint64_t b) {
    uint64_t a0 = (uint32_t)a, a1 = a >> 32, b0 = (uint32_t)b, b1 = b >> 32;
    uint64_t low = a0 * b0;
    uint64_t middle = a1 * b0 + (low >> 32);
    uint64_t cross = a0 * b1 + (uint32_t)middle;
    return (Wide){a1 * b1 + (middle >> 32) + (cross >> 32), (cross << 32) | (uint32_t)low};
}
static bool less(Wide a, Wide b) { return a.hi < b.hi || (a.hi == b.hi && a.lo < b.lo); }

/* Verify a quoted floor quotient without a 128-bit division or trusting the client price. */
static bool exact_quote(uint64_t amount, uint64_t in, uint64_t out, uint64_t quoted) {
    uint64_t fee = (amount / 1000) * 3 + ((amount % 1000) * 3 + 999) / 1000;
    uint64_t effective = amount - fee;
    if (!in || !effective || !quoted || quoted >= out || in > UINT64_MAX - amount)
        return false;
    uint64_t denominator = in + effective;
    Wide numerator = multiply(effective, out);
    return !less(numerator, multiply(quoted, denominator)) &&
           less(numerator, multiply(quoted + 1, denominator));
}
static uint64_t swap(Context *c, bool buy, bool native, uint64_t amount, uint64_t output) {
    SolAccountInfo *a = c->a;
    const bool tsla = same(a[PASS].key, &TSLA_ID);
    if (tsla && read64(a[STATE].data) != PUBLIC_SUPPLY)
        return ERROR_INVALID_ARGUMENT;
    if (!reserve(&a[EXTRA], tsla ? &TSLA_POOL_CASH_ID : &AMZN_POOL_CASH_ID, &CASH_ID, a[AUTH].key) ||
        !reserve(&a[EXTRA + 1], tsla ? &TSLA_POOL_PASS_ID : &AMZN_POOL_PASS_ID, a[PASS].key, a[AUTH].key) ||
        (native && !reserve(&a[EXTRA + 2], &CONVERSION_CASH_ID, &CASH_ID, a[AUTH].key)))
        return ERROR_INVALID_ACCOUNT_DATA;
    const int pool_in = buy ? EXTRA : EXTRA + 1, pool_out = buy ? EXTRA + 1 : EXTRA;
    const uint64_t input = buy && native ? amount / 10 : amount;
    if (!buy && native && output % 10 != 0)
        return ERROR_INVALID_ARGUMENT;
    const uint64_t pool_quote = !buy && native ? output / 10 : output;
    if (!exact_quote(input, read64(a[pool_in].data + 64), read64(a[pool_out].data + 64), pool_quote))
        return ERROR_INVALID_ARGUMENT;

    uint64_t liquidity = read64(a[STATE].data + 8);
    if (native && ((buy && liquidity > UINT64_MAX - amount) || (!buy && output > liquidity)))
        return ERROR_INSUFFICIENT_FUNDS;
    uint64_t err;
    if (buy && native && (err = native_move(c, USER, AUTH, amount)))
        return err;
    int source = buy ? (native ? EXTRA + 2 : USER_CASH) : USER_PASS;
    int destination = buy ? USER_PASS : (native ? EXTRA + 2 : USER_CASH);
    if ((err = token_move(c, source, pool_in, buy ? CASH : PASS, buy && native ? AUTH : USER, input)))
        return err;
    if ((err = token_move(c, pool_out, destination, buy ? PASS : CASH, AUTH, pool_quote)))
        return err;
    if (!buy && native && (err = native_move(c, AUTH, USER, output)))
        return err;
    if (native)
        write64(a[STATE].data + 8, buy ? liquidity + amount : liquidity - output);
    return SUCCESS;
}

uint64_t entrypoint(const uint8_t *input) {
    SolAccountInfo a[EXTRA + 3];
    SolParameters p = {.ka = a};
    if (!sol_deserialize(input, &p, EXTRA + 3) || p.data_len != 26 || p.data[0] > SELL || p.data[1] > 1)
        return ERROR_INVALID_INSTRUCTION_DATA;
    unsigned op = p.data[0];
    bool native = p.data[1] != 0;
    unsigned count = EXTRA + (op == CLAIM ? 1 : 2) + (op >= BUY && native ? 1 : 0);
    uint64_t amount = read64(p.data + 2), output = read64(p.data + 10), minimum = read64(p.data + 18);
    if (p.ka_num != count || !amount || !output || output < minimum || (op == CLAIM && native))
        return ERROR_INVALID_ARGUMENT;
    if (!a[USER].is_signer)
        return ERROR_MISSING_REQUIRED_SIGNATURES;
    if (!same(a[TOKEN].key, &TOKEN_ID) || !a[TOKEN].executable || !same(a[SYSTEM].key, &SYSTEM_ID) ||
        !a[SYSTEM].executable)
        return ERROR_INCORRECT_PROGRAM_ID;
    if (!same(a[STATE].key, &MARKET_STATE_ID) || !same(a[STATE].owner, p.program_id) ||
        a[STATE].data_len != STATE_SIZE || ((op <= MINT || native) && !a[STATE].is_writable) ||
        !same(a[CASH].key, &CASH_ID) || !(same(a[PASS].key, &TSLA_ID) || same(a[PASS].key, &AMZN_ID)) ||
        !token_account(&a[USER_CASH], &CASH_ID, a[USER].key) ||
        !token_account(&a[USER_PASS], a[PASS].key, a[USER].key))
        return ERROR_INVALID_ACCOUNT_DATA;
    uint8_t bump;
    SolPubkey expected;
    SolSignerSeed parts[] = {{(const uint8_t *)"market", 6}, {&bump, 1}};
    if (sol_try_find_program_address(parts, 1, p.program_id, &expected, &bump) ||
        !same(&expected, a[AUTH].key) || !same(a[AUTH].owner, &SYSTEM_ID) || a[AUTH].data_len != 0 ||
        same(a[USER].key, &expected))
        return ERROR_INVALID_ARGUMENT;
    Context c = {a, count, {parts, 2}};
    if (op == CLAIM)
        return claim(&c, amount, output);
    if (op == MINT)
        return subscribe(&c, native, amount, output);
    return swap(&c, op == BUY, native, amount, output);
}
