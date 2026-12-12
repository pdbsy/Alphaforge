#!/bin/bash
set -euo pipefail
if [ "$#" -ne 0 ]; then
  echo "check-local.sh accepts no arguments" >&2
  exit 2
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.."

# Use only the already provisioned macOS arm64 contract tools. No installation or network access.
python3.12 -I - <<'PY'
from hashlib import sha256
import json
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory

root = Path.cwd()
contracts = root / "contracts"
checks = root / ".checks/af-chain01"
binaries = checks / "toolchain/bin"
harness = root / "tools/multichain/contract-checks/SettlementGuards.t.sol"
lock = json.loads((contracts / "toolchain.lock.json").read_bytes())
pins = json.loads((contracts / "openzeppelin-pragma-pins.json").read_bytes())
if (sys.platform, platform.machine()) != ("darwin", "arm64") or platform.python_version() != lock["pythonTested"]:
    raise SystemExit("Expected locked Darwin arm64 CPython toolchain")


def verify(path, expected):
    if not path.is_file() or path.resolve() != path or sha256(path.read_bytes()).hexdigest() != expected:
        raise SystemExit("Missing or changed contract input: " + path.name)


# The lock pins the archive. Check the extracted executable just as the local EVM adapter does.
verify(binaries / "forge", "051dc63dd492b3eb85a8d4fecafd4b0701ad9b2b2ece92237e9ceee3f589ad5c")
verify(binaries / "solc", lock["solc"]["sha256"])
for item in pins["files"]:
    verify(contracts / "node_modules/@alphaforge/openzeppelin-pinned" / item["path"], item["derivedSha256"])

expected = {
    "StrategyGuardTest": {
        "test_TradeGuardAndBalances()", "test_TradeShortDeliveryRollsBack()", "test_GrantNaturalExpiryAndDeadline()",
    },
    "LaunchGuardTest": {
        "test_SubscriptionGuardAndLaunch()", "test_SubscriptionShortDeliveryRollsBack()", "test_WrongLpReportRollsBack()",
    },
    "MarketGuardTest": {
        "test_ClaimFundingShortReceiptAndRecovery()", "test_PrefundCannotChangeInitialShares()",
        "test_InitialFundingShortReceiptRollsBack()", "test_NonzeroRouterBalancesSurviveBuySellAndRejection()",
    },
}
with TemporaryDirectory(dir=checks, prefix="settlement-checks-") as work:
    run = subprocess.run(
        [binaries / "forge", "test", "--offline", "--chain-id", "46630", "--threads", "1",
         "--use", binaries / "solc", "--match-path", harness, "--remappings", "src/=src/",
         "--remappings", "test/=test/", "--out", work + "/out", "--cache-path", work + "/cache", "--json"],
        cwd=contracts, env={"PATH": str(binaries) + ":/usr/bin:/bin", "HOME": work,
                            "FOUNDRY_DIR": work + "/foundry", "SVM_HOME": work + "/svm",
                            "FOUNDRY_PROFILE": "default", "FOUNDRY_TEST": str(harness.parent),
                            "FOUNDRY_TEST_FAILURES_FILE": work + "/test-failures"},
        stdout=subprocess.PIPE, timeout=90, check=False,
    )
    if run.returncode:
        sys.stderr.buffer.write(run.stdout)
        raise SystemExit(run.returncode)
    suites = json.loads(run.stdout)
    if set(suites) != {str(harness) + ":" + suite for suite in expected}:
        raise SystemExit("Unexpected settlement test suites")
    for suite, tests in expected.items():
        results = suites[str(harness) + ":" + suite]["test_results"]
        if set(results) != tests or any(test["status"] != "Success" for test in results.values()):
            raise SystemExit("Missing, skipped or failed tests in " + suite)
        for name in sorted(tests):
            print("PASS", suite + "." + name)

    # The reserve's scalar price() and the feed's observation tuple share a selector.
    # Bind each assertion to this compilation so a stale artifact cannot qualify.
    feed = ["uint256", "uint64", "bytes32"]
    for path, outputs in [
        ("AlphaForgeTestStock.sol/IAlphaForgeReferenceFeed", feed),
        ("AlphaForgeStrategyVault.sol/AlphaForgeStrategyReferenceFeed", feed),
        ("AlphaForgeStrategyVault.sol/AlphaForgeStockReserve", ["uint256"]),
    ]:
        abi = json.loads((Path(work) / "out" / (path + ".json")).read_bytes())["abi"]
        prices = [item for item in abi if item.get("type") == "function" and item["name"] == "price"]
        if (len(prices) != 1 or prices[0]["inputs"] or prices[0]["stateMutability"] != "view" or
                [item["type"] for item in prices[0]["outputs"]] != outputs):
            raise SystemExit("Unexpected price ABI for " + path)
        print("PASS", path, "price()", outputs)
PY
