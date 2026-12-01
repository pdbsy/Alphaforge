/* AlphaForge local cash Vault. Instruction data: deposit(0) or withdraw(1), then a little-endian u64.
 * CASH and PASS both use six decimals. Their transfers execute atomically in one instruction. */
#include <sol/cpi.h>
#include <sol/deserialize.h>
#include "fixture_mints.h"

enum { USER, PDA, CASH_MINT, PASS_MINT, USER_CASH, USER_PASS, VAULT_CASH, VAULT_PASS, TOKEN, COUNT };

static bool token_account(const SolAccountInfo *account, const SolPubkey *mint, const SolPubkey *authority) {
    return account->is_writable && SolPubkey_same(account->owner, &TOKEN_ID) &&
           account->data_len == 165 && account->data[108] == 1 &&
           SolPubkey_same((const SolPubkey *)account->data, mint) &&
           SolPubkey_same((const SolPubkey *)(account->data + 32), authority);
}

static bool exclusive_custody(const SolAccountInfo *account) {
    /* COption tags for delegate and close_authority in a classic SPL Token account. */
    return account->data[72] == 0 && account->data[73] == 0 && account->data[74] == 0 && account->data[75] == 0 &&
           account->data[129] == 0 && account->data[130] == 0 && account->data[131] == 0 && account->data[132] == 0;
}

static uint64_t move_tokens(SolAccountInfo *a, bool withdraw, int mint, int wallet, int vault,
                            uint8_t *checked_transfer, const SolSignerSeeds *seeds) {
    SolAccountMeta keys[] = {
        {a[withdraw ? vault : wallet].key, true, false}, {a[mint].key, false, false},
        {a[withdraw ? wallet : vault].key, true, false}, {a[withdraw ? PDA : USER].key, false, true}
    };
    SolInstruction ix = {a[TOKEN].key, keys, 4, checked_transfer, 10};
    return sol_invoke_signed(&ix, a, COUNT, seeds, withdraw ? 1 : 0);
}

uint64_t entrypoint(const uint8_t *input) {
    SolAccountInfo a[COUNT];
    SolParameters p = {.ka = a};
    if (!sol_deserialize(input, &p, COUNT) || p.ka_num != COUNT || p.data_len != 9 || p.data[0] > 1)
        return ERROR_INVALID_INSTRUCTION_DATA;
    if (!a[USER].is_signer) return ERROR_MISSING_REQUIRED_SIGNATURES;
    if (!a[TOKEN].executable || !SolPubkey_same(a[TOKEN].key, &TOKEN_ID)) return ERROR_INCORRECT_PROGRAM_ID;
    if (!SolPubkey_same(a[CASH_MINT].key, &CASH_ID) ||
        !(SolPubkey_same(a[PASS_MINT].key, &TSLA_ID) || SolPubkey_same(a[PASS_MINT].key, &AMZN_ID)))
        return ERROR_INVALID_ARGUMENT;

    SolPubkey expected;
    uint8_t bump;
    SolSignerSeed parts[] = {{(const uint8_t *)"vault", 5}, {a[USER].key->x, 32}, {a[PASS_MINT].key->x, 32}, {&bump, 1}};
    if (sol_try_find_program_address(parts, 3, p.program_id, &expected, &bump) ||
        !SolPubkey_same(&expected, a[PDA].key) || SolPubkey_same(a[USER].key, a[PDA].key)) return ERROR_INVALID_ARGUMENT;
    if (!token_account(&a[USER_CASH], a[CASH_MINT].key, a[USER].key) ||
        !token_account(&a[USER_PASS], a[PASS_MINT].key, a[USER].key) ||
        !token_account(&a[VAULT_CASH], a[CASH_MINT].key, &expected) ||
        !token_account(&a[VAULT_PASS], a[PASS_MINT].key, &expected) ||
        !exclusive_custody(&a[VAULT_CASH]) || !exclusive_custody(&a[VAULT_PASS])) return ERROR_INVALID_ACCOUNT_DATA;

    uint8_t data[10] = {12}; /* SPL TransferChecked */
    bool nonzero = false;
    for (int i = 1; i <= 8; i++) { data[i] = p.data[i]; nonzero |= data[i] != 0; }
    if (!nonzero) return ERROR_INVALID_INSTRUCTION_DATA;
    data[9] = 6;
    const bool withdraw = p.data[0] == 1;
    SolSignerSeeds signer = {parts, 4};
    uint64_t err = move_tokens(a, withdraw, CASH_MINT, USER_CASH, VAULT_CASH, data, &signer);
    if (err) return err;
    return move_tokens(a, withdraw, PASS_MINT, USER_PASS, VAULT_PASS, data, &signer);
}
