"""Prepare both native Solana programs, LiteSVM and the browser driver for this checkout."""
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
CHECKS = ROOT / ".checks"
SDK_COMMIT = "d9f20e951a06b61e4505da0955228020b96a8915"
PLATFORM_ARCHIVE = (
    "platform-tools-osx-aarch64.tar.bz2",
    "https://github.com/anza-xyz/platform-tools/releases/download/v1.51/platform-tools-osx-aarch64.tar.bz2",
    "a1e32b3137fe8199fa76da81c43ec0122bdbd27acf1279f38d8d265f7a6e6cb3",
)
SDK_ARCHIVE = (
    f"solana-{SDK_COMMIT}.tar.gz",
    f"https://codeload.github.com/solana-labs/solana/tar.gz/{SDK_COMMIT}",
    "9687abbd4f97ceb17f03fde6bc2ad61983c496c782c21be0423245dbc9225771",
)


def check_host():
    if (sys.implementation.name, sys.version_info[:3], platform.system(), platform.machine()) != (
        "cpython", (3, 12, 9), "Darwin", "arm64"
    ):
        raise SystemExit("Native SBF tools require CPython 3.12.9 on Apple Silicon macOS")
    if subprocess.check_output(["node", "-p", "process.arch"], text=True).strip() != "arm64":
        raise SystemExit("Native Solana checks require arm64 Node")
    package = json.loads((ROOT / "package.json").read_text())
    for tool, expected in [
        ("node", "v" + (ROOT / ".node-version").read_text().strip()),
        ("npm", package["packageManager"].removeprefix("npm@")),
    ]:
        actual = subprocess.check_output([tool, "--version"], cwd=ROOT, text=True).strip()
        if actual != expected:
            raise SystemExit(f"Expected {tool} {expected}, got {actual}")


@contextmanager
def verified_archive(record, offline, temp):
    name, url, digest = record
    path = (offline if offline is not None else temp) / name
    if offline is None:
        with urlopen(url, timeout=90) as source, path.open("xb") as dest:
            if not source.url.startswith("https://"):
                raise ValueError("Insecure release archive redirect")
            shutil.copyfileobj(source, dest)
    with path.open("rb") as archive:
        if hashlib.file_digest(archive, "sha256").hexdigest() != digest:
            raise ValueError(f"SHA-256 mismatch for {name}")
        print(f"{name} SHA-256 {digest}", flush=True)
        archive.seek(0)
        yield archive


def extract_files(stream, prefix, paths, dest):
    # Only materialize named regular files. No archive ownership, modes, links or paths are applied.
    wanted = {prefix + path: path for path in paths}
    with tarfile.open(fileobj=stream, mode="r|*") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            if name not in wanted:
                continue
            if not member.isfile():
                raise ValueError(f"Expected regular file: {name}")
            target = dest / wanted.pop(name)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, target.open("xb") as out:
                shutil.copyfileobj(source, out)
            if not wanted:
                break
    if wanted:
        raise ValueError(f"Missing archive files: {sorted(wanted)}")


def build_programs(offline, temp):
    # -I excludes the sibling module directory from sys.path. Load SDK_FILES from this exact builder.
    import runpy
    builder = ROOT / "tools/solana/build_vault.py"
    sdk_files = runpy.run_path(str(builder))["SDK_FILES"]
    llvm = temp / "llvm"
    sdk = temp / "sdk"
    with verified_archive(PLATFORM_ARCHIVE, offline, temp) as stream:
        extract_files(stream, "llvm/", ("bin/clang-19", "bin/lld", "lib/clang/19/include/stdbool.h"), llvm)
    with verified_archive(SDK_ARCHIVE, offline, temp) as stream:
        extract_files(stream, f"solana-{SDK_COMMIT}/sdk/sbf/c/", sdk_files, sdk)
    for flags in (["--market"], []):
        subprocess.run([sys.executable, "-I", builder, *flags, llvm, sdk], cwd=ROOT, check=True)


def prepare_browser(offline, temp):
    browser = json.loads((ROOT / "planning/coverage-toolchain.lock.json").read_text())["browser"]
    package = browser["package"]
    record = (package["url"].rsplit("/", 1)[-1], package["url"], package["sha256"])
    dest = CHECKS / "solana-browser/package"
    if not dest.exists():
        staged = temp / "package"
        with verified_archive(record, offline, temp) as stream:
            extract_files(stream, "package/", browser["installedFiles"], staged)
        verify_driver(staged)
        dest.parent.mkdir(parents=True, exist_ok=True)
        staged.rename(dest)
    verify_driver(dest)


def verify_driver(path):
    subprocess.run(["node", "--input-type=module", "-e", """
import { readFileSync } from 'node:fs';
import { verifyInstallation } from './tools/coverage/toolchain.mjs';
const lock = JSON.parse(readFileSync('planning/coverage-toolchain.lock.json', 'utf8'));
console.log('playwright-core', lock.browser.package.version,
            verifyInstallation(process.argv[1], lock.browser.installedFiles));
""", path], cwd=ROOT, check=True)


def prepare_vm(offline):
    venv = CHECKS / "solana-svm"
    subprocess.run([sys.executable, "-I", "-m", "venv", venv], check=True)
    source = (["--index-url", "https://pypi.org/simple"] if offline is None else
              ["--no-index", "--find-links", str(offline / "wheels")])
    # Ignore host pip settings, including extra package indexes, and recheck wheel hashes on retries.
    env = {**os.environ, "PIP_CONFIG_FILE": os.devnull}
    subprocess.run([
        venv / "bin/python", "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
        "--no-cache-dir", "install", "--force-reinstall", "--only-binary=:all:", "--require-hashes",
        *source, "-r", ROOT / "tools/solana/requirements-svm.txt",
    ], cwd=ROOT, env=env, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline-inputs", type=Path, help="verified release archives and wheels/ directory")
    args = parser.parse_args()
    check_host()
    offline = args.offline_inputs.resolve() if args.offline_inputs is not None else None
    CHECKS.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="solana-build-", dir=CHECKS) as directory:
        temp = Path(directory)
        build_programs(offline, temp)
        prepare_browser(offline, temp)
    prepare_vm(offline)


if __name__ == "__main__":
    main()
