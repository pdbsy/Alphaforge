"""Rebuild or verify the local SBF programs from pinned Anza/macOS-arm64 and Solana C SDK inputs."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PROGRAM = ROOT / "programs/solana-vault"
OUTPUT = ROOT / ".checks/solana-vault/alphaforge_vault.so"
EXPECTED_IMAGE = "6540b0d01bd32df1858cbdc727696477b09a1c6fb8969ea03ffe6583e9d26035"
SDK_FILES = ["sbf.ld"] + [
    f"inc/sol/{name}.h" for name in ("constants", "types", "pubkey", "entrypoint", "cpi", "deserialize")
]


def verified_copy(src, dest, expected):
    with src.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"unexpected build input: {src.name}")
        stream.seek(0)
        with dest.open("xb") as out:
            shutil.copyfileobj(stream, out)


def build():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--market", action="store_true", help="build the native market instead of the cash Vault")
    parser.add_argument("llvm", type=Path, help="platform-tools v1.51 llvm directory")
    parser.add_argument("sdk", type=Path, help="Solana v1.18.26 sdk/sbf/c directory")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="alphaforge-sbf-") as temp:
        dest = Path(temp)
        for item, name, digest in [
            ("bin/clang-19", "clang", "ec3fc09b50c81d5d7cd5925b6671ee69d340ae251949589ddfae4d66dfbde3ac"),
            ("bin/lld", "ld.lld", "969e4ced1adfa882763460657b0cd817f02ec172c21799d9c068becbee26941b"),
            ("lib/clang/19/include/stdbool.h", "stdbool.h", "48655faf4ebd4ca0af26a1ee8e3e16f8dc68385c9cd550ffb3629320681305b3"),
        ]:
            verified_copy(args.llvm / item, dest / name, digest)
        (dest / "clang").chmod(0o700)
        (dest / "ld.lld").chmod(0o700)
        sdk_hash = hashlib.sha256()
        for name in SDK_FILES:
            content = (args.sdk / name).read_bytes()
            sdk_hash.update(name.encode() + bytes(1) + content)
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        if sdk_hash.hexdigest() != "13b234bc2598095bf9071fdcaeb1be533721a6e6b0376e86d308815bde99726d":
            raise ValueError("unexpected SDK headers or linker script")
        keys = {name: hashlib.sha256(("AlphaForge/Solana/mock/v1/mint/" + asset).encode()).digest()
                for name, asset in [("CASH", "AF-USDC"), ("TSLA", "TSLA"), ("AMZN", "AMZN"),
                                    ("STOCK_TSLA", "STOCK-TSLA"), ("STOCK_AMZN", "STOCK-AMZN")]}
        keys["TOKEN"] = bytes.fromhex("06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9")
        (dest / "fixture_mints.h").write_text("".join(
            "static const SolPubkey %s_ID = {{%s}};\n" % (name, ",".join(map(str, key))) for name, key in keys.items()))
        if args.market:
            alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
            def fixture(label):
                return hashlib.sha256(("AlphaForge/Solana/mock/v1/" + label).encode()).digest()
            def token_account(owner_label, asset):
                owner = fixture(owner_label)
                n = int.from_bytes(owner, "big")
                encoded = ""
                while n:
                    n, digit = divmod(n, 58)
                    encoded = alphabet[digit] + encoded
                encoded = "1" * (len(owner) - len(owner.lstrip(bytes(1)))) + encoded
                return fixture("token-account/" + encoded + "/" + asset)
            market_keys = {"SYSTEM": bytes(32), "MARKET_STATE": fixture("state/market"),
                           "TREASURY": fixture("subscription-proceeds"),
                           "CLAIM_CASH": token_account("claim-reserve/4", "AF-USDC"),
                           "ISSUE_PASS": token_account("issuance/2", "TSLA"),
                           "TREASURY_CASH": token_account("subscription-proceeds", "AF-USDC"),
                           "CONVERSION_CASH": token_account("conversion-reserve/2", "AF-USDC")}
            for strategy in ("TSLA", "AMZN"):
                for name, asset in (("PASS", strategy), ("CASH", "AF-USDC")):
                    market_keys[f"{strategy}_POOL_{name}"] = token_account("pool/" + strategy, asset)
            (dest / "fixture_market.h").write_text("".join(
                "static const SolPubkey %s_ID = {{%s}};\n" % (name, ",".join(map(str, key))) for name, key in market_keys.items()))
        source = ROOT / "programs/solana-market/market.c" if args.market else PROGRAM / "vault.c"
        shutil.copyfile(source, dest / "vault.c")
        env = {"PATH": os.defpath, "LC_ALL": "C"}
        subprocess.run(["./clang", "--no-default-config", "-target", "sbf", "-O2", "-std=c17", "-fPIC",
                        "-Werror", "-fno-builtin", "-nostdinc", "-isystem", "inc", "-I.", "-c", "vault.c", "-o", "vault.o"],
                       cwd=dest, env=env, check=True)
        subprocess.run(["./ld.lld", "-z", "notext", "-shared", "--Bdynamic", "-T", "sbf.ld",
                        "--entry", "entrypoint", "--strip-all", "-o", "vault.so", "vault.o"],
                       cwd=dest, env=env, check=True)
        image = (dest / "vault.so").read_bytes()
        digest = hashlib.sha256(image).hexdigest()
        output = ROOT / ".checks/solana-market/alphaforge_market.so" if args.market else OUTPUT
        expected_digest = "126524954ef5ee1eb0ad7a5b40a9125315a619e63d28c1dd7f6cf90eefcbba3c" if args.market else EXPECTED_IMAGE
        if digest != expected_digest:
            raise ValueError(f"unexpected local SBF ELF digest: {digest}")
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as artifact:
            artifact.write(image)
        os.replace(artifact.name, output)
        print(source.name, "SBF SHA-256", digest)


if __name__ == "__main__":
    build()
