"""Simulate the product's unsigned instruction bundles in LiteSVM, with public fixture accounts."""
import hashlib
import json
import struct
import subprocess
import sys
from pathlib import Path
from solders.account import Account
from solders.instruction import AccountMeta, Instruction
from solders.litesvm import LiteSVM
from solders.message import Message
from solders.pubkey import Pubkey
from solders.transaction import Transaction
from solders.transaction_metadata import FailedTransactionMetadata, SimulatedTransactionInfo

ROOT = Path(__file__).resolve().parents[2]
SYSTEM = Pubkey.default()
TOKEN = Pubkey.from_string("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
pubkey = Pubkey.from_string


def pack_control(control):
    keys = b"".join(bytes(pubkey(address)) for address in control["claimed"])
    return (struct.pack("<QQB", int(control["issued"]), int(control["liquidity"]), len(keys) // 32)
            + keys.ljust(3200, bytes(1)))


def pack_vault(row):
    values = [int(row[name]) for name in ("version", "costBasis", "realizedPnl", "totalBuy",
                                          "expiry", "maxOrder", "maxTotalBuy", "slippageBps")]
    executor = bytes(pubkey(row["executor"])) if row["executor"] else bytes(32)
    custody = b"".join(bytes(pubkey(row[name])) for name in ("cash", "pass", "stock"))
    return struct.pack("<QQqQQQQQ", *values) + executor + bytes([row["closed"]]) + custody


def pack_feed(feed):
    values = [int(feed[name]) for name in ("price", "observedAt", "sessionOpen", "sessionClose", "calendarObservedAt")]
    return struct.pack("<5Q", *values) + bytes(pubkey(feed["cash"])) + bytes(pubkey(feed["stock"]))

def instruction(ix):
    return Instruction(pubkey(ix["programId"]), bytes.fromhex(ix["dataHex"]),
                       [AccountMeta(pubkey(k["pubkey"]), k["isSigner"], k["isWritable"]) for k in ix["keys"]])


def check(scenario, regression=False):
    vm = LiteSVM().with_spl_programs().with_sigverify(False)
    vault_program = pubkey(scenario["vaultProgram"])
    market_program = pubkey(scenario["marketProgram"])
    for program, name, digest in [
        (vault_program, "vault", "6540b0d01bd32df1858cbdc727696477b09a1c6fb8969ea03ffe6583e9d26035"),
        (market_program, "market", "126524954ef5ee1eb0ad7a5b40a9125315a619e63d28c1dd7f6cf90eefcbba3c"),
    ]:
        image = (ROOT / f".checks/solana-{name}/alphaforge_{name}.so").read_bytes()
        if hashlib.sha256(image).hexdigest() != digest:
            raise ValueError(f"unexpected {name} program image")
        vm.add_program(program, image)
    state_key = pubkey(scenario["marketState"])
    data = pack_control(scenario["control"])
    vm.set_account(state_key, Account(vm.minimum_balance_for_rent_exemption(len(data)), data, market_program))
    def put_program_account(key, data):
        lamports = vm.minimum_balance_for_rent_exemption(len(data))
        vm.set_account(pubkey(key), Account(lamports, data, vault_program))

    for vault in scenario["vaultAccounts"]:
        put_program_account(vault["key"], pack_vault(vault))
    payer = pubkey(scenario["payer"])
    rent = vm.minimum_balance_for_rent_exemption(0)
    vm.set_account(payer, Account(1_000_000_000, b"", SYSTEM))
    rows = scenario["genesis"]
    supplies = {}
    for row in rows:
        if row["mint"]:
            supplies[row["mint"]] = supplies.get(row["mint"], 0) + int(row["amount"])
    for mint, supply in supplies.items():
        # Classic SPL Mint: no mint/freeze authorities, exact fixture supply, six decimals.
        data = bytearray(82)
        struct.pack_into("<QBB", data, 36, supply, 6, 1)
        vm.set_account(pubkey(mint), Account(vm.minimum_balance_for_rent_exemption(82), bytes(data), TOKEN))
    for row in rows:
        if row["mint"]:
            data = bytearray(165)
            data[:32] = bytes(pubkey(row["mint"]))
            data[32:64] = bytes(pubkey(row["owner"]))
            struct.pack_into("<Q", data, 64, int(row["amount"]))
            data[108] = 1  # AccountState::Initialized
            account = Account(vm.minimum_balance_for_rent_exemption(165), bytes(data), TOKEN)
        else:
            account = Account(rent + int(row["amount"]), b"", SYSTEM)
        vm.set_account(pubkey(row["key"]), account)

    def simulate(instructions):
        message = Message.new_with_blockhash(instructions, payer, vm.latest_blockhash())
        return vm.simulate_transaction(Transaction.new_unsigned(message))

    units = []
    rejected = 0
    for index, step in enumerate(scenario["steps"]):
        clock = vm.get_clock()
        clock.unix_timestamp = int(step["feeds"][0]["now"])
        vm.set_clock(clock)
        for feed in step["feeds"]:
            put_program_account(feed["key"], pack_feed(feed))
        instructions = [instruction(ix) for ix in step["instructions"]]
        for entry in instructions:
            if any(key.is_signer and not key.pubkey.is_on_curve() for key in entry.accounts):
                raise AssertionError("an outer signer is off curve")
        ix, = instructions
        is_vault = step["action"] not in ("claim", "mint", "buy", "sell")
        if ix.program_id != (vault_program if is_vault else market_program):
            raise AssertionError("unexpected outer program")
        if regression and not is_vault:
            authority, _ = Pubkey.find_program_address([b"market"], market_program)
            if ix.accounts[1].pubkey != authority:
                raise AssertionError("wrong market authority")
            if step["action"] in ("buy", "sell"):
                data = bytearray(ix.data)
                struct.pack_into("<Q", data, 18, (1 << 64) - 1)
                if not isinstance(simulate([Instruction(market_program, bytes(data), ix.accounts)]), FailedTransactionMetadata):
                    raise AssertionError("minimum output was not enforced")
                rejected += 1
        if regression and step["action"] in ("deposit", "withdraw"):
            owner, pda, cash_mint, pass_mint, *rest = ix.accounts
            expected, _ = Pubkey.find_program_address([b"vault", bytes(owner.pubkey), bytes(pass_mint.pubkey)], vault_program)
            if expected != pda.pubkey:
                raise AssertionError("wrong client PDA")
            alterations = [
                [AccountMeta(owner.pubkey, False, False), *ix.accounts[1:]],
                [AccountMeta(payer, True, False), *ix.accounts[1:]],
                [owner, pda, pass_mint, cash_mint, *rest],
            ]
            for keys in alterations:
                if not isinstance(simulate([Instruction(vault_program, ix.data, keys)]), FailedTransactionMetadata):
                    raise AssertionError("Vault accepted invalid owner, authority or mint")
                rejected += 1
            if step.get("testPartialDeposit"):
                # Alice can cover 30 AF-USDC but owns only 22 TSLA PASS. The second CPI must fail.
                too_many = bytes([0]) + struct.pack("<Q", 30_000_000)
                if not isinstance(simulate([Instruction(vault_program, too_many, ix.accounts)]), FailedTransactionMetadata):
                    raise AssertionError("Vault accepted a partial deposit")
                rejected += 1
        if regression and step["action"] in ("stockBuy", "stockSell"):
            now = clock.unix_timestamp
            for offset, value in [(9, (1 << 64) - 1), (17, now - 1), (25, (1 << 64) - 1)]:
                data = bytearray(ix.data)
                struct.pack_into("<Q", data, offset, value)
                if not isinstance(simulate([Instruction(vault_program, bytes(data), ix.accounts)]), FailedTransactionMetadata):
                    raise AssertionError("stock order accepted an invalid limit, deadline or version")
                rejected += 1
            # The fixed feed and session must both be current at execution, even with a valid deadline.
            feed = next(f for f in step["feeds"] if pubkey(f["key"]) in {a.pubkey for a in ix.accounts})
            for field, value in [("observedAt", now - 86400), ("sessionClose", now - 1), ("price", 0)]:
                put_program_account(feed["key"], pack_feed({**feed, field: value}))
                if not isinstance(simulate(instructions), FailedTransactionMetadata):
                    raise AssertionError("stock order accepted unavailable fixture pricing")
                rejected += 1
            put_program_account(feed["key"], pack_feed(feed))
        result = simulate(instructions)
        if not isinstance(result, SimulatedTransactionInfo):
            raise AssertionError(f"Step {index + 1} failed: {result}")
        # simulate_transaction has no side effects. Advance this private fixture from VM output.
        for key, account in result.post_accounts():
            vm.set_account(key, account)
        if regression:
            for denied in step["rejectedOrders"]:
                if not isinstance(simulate([instruction(denied)]), FailedTransactionMetadata):
                    raise AssertionError(f"Step {index + 1}: delegated order exceeded its grant")
                rejected += 1
        for row, raw in zip(rows, step["balances"], strict=True):
            account = vm.get_account(pubkey(row["key"]))
            actual = struct.unpack_from("<Q", account.data, 64)[0] if row["mint"] else account.lamports - rent
            if actual != int(raw):
                raise AssertionError(f"Step {index+1}: {row['key']} {actual} != {raw}")
        if vm.get_account(state_key).data != pack_control(step["control"]):
            raise AssertionError("market control state diverged")
        for vault in step["vaultAccounts"]:
            if vm.get_account(pubkey(vault["key"])).data != pack_vault(vault):
                raise AssertionError(f"Step {index+1}: Vault accounting or permissions diverged")
        units.append(result.meta().compute_units_consumed())
        if regression and step["action"] == "claim":
            if not isinstance(simulate(instructions), FailedTransactionMetadata):
                raise AssertionError("duplicate credit claim succeeded")
            rejected += 1
    return {"computeUnits": units, "balancesCheckedPerOrder": len(rows), "rejectionsChecked": rejected}


if __name__ == "__main__":
    if sys.argv[1:] == ["--order"]:
        scenario = json.load(sys.stdin)
        result = check(scenario)
        value, = result["computeUnits"]
        print(json.dumps({"computeUnits": value}))
    elif len(sys.argv) == 1:
        scenario = json.loads(subprocess.check_output(["node", "tools/solana/scenario.ts"], cwd=ROOT))
        result = check(scenario, regression=True)
        costs = result.pop("computeUnits")
        print(json.dumps({"unsignedTransactions": len(costs), "computeUnitsMin": min(costs),
                          "computeUnitsMax": max(costs), **result}))
    else:
        raise SystemExit("unknown mode")
