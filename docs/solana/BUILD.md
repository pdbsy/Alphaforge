# AlphaForge Solana 原生构建与发行复验

本地 Hackathon 版的市场和 Vault 使用 Anza 的 SBF 编译器，在 Apple Silicon macOS 上构建。一次复验会从 C 源码生成两份 ELF，将它们加载到 LiteSVM，再启动本机 Chrome 完成回环页面测试。浏览器使用临时 profile，VM 使用预置账户和无签名交易。

## 从干净检出运行

全仓发行复验优先直接克隆官方仓库的全部分支和完整历史。将 `SOURCE_COMMIT` 设为交付清单中的完整源提交 C，保留交付方给出的 C、清单 R、快照 S 引用。每个新克隆使用自己的依赖、浏览器 profile 和 SQLite 数据。

```bash
git clone https://github.com/pdbsy/Alphaforge.git AlphaForge-Solana-verify
cd AlphaForge-Solana-verify
git checkout --detach "$SOURCE_COMMIT"
```

如果 C 仅保存在本地候选仓库，将 `SOURCE_REPOSITORY` 设为该仓库的绝对路径，改用下列命令：

```bash
git clone --no-local "$SOURCE_REPOSITORY" AlphaForge-Solana-verify
cd AlphaForge-Solana-verify
git checkout --detach "$SOURCE_COMMIT"
```

从本地候选克隆后，**执行全仓门禁前**，保留本地候选 remote 并将 `origin` 指向官方仓库，补取全部官方分支：

```bash
git remote rename origin candidate
git remote add origin https://github.com/pdbsy/Alphaforge.git
git fetch --no-tags origin
```

本地仓库可能只以 `refs/remotes/origin/*` 保存旧分支。再次克隆会遗漏这些远端跟踪引用及仅由它们保留的对象，即使 `--is-shallow-repository` 返回 `false`。全仓测试按引用名读取历史证据，须保留这些源 refs。下面可核对候选身份和一条 Fair Launch 历史见证：

```bash
git rev-parse HEAD 'HEAD^{tree}' --is-shallow-repository
git status --short
witness=$(git rev-parse --verify 'refs/remotes/origin/codex/alphaforge-fair-launch-v3-20261009^{commit}')
test "$witness" = 2180cea918669d62c0f2e19a93f80ae23b28df81
```

`test` 退出 0 表示该官方分支指向仓库锁定的见证提交。补取官方分支只服务于全仓历史检查。仅运行下文的原生离线复验时，可直接从本地完整克隆使用已核验的离线输入。

准备 CPython 3.12.9、Apple Silicon 原生 Node 24.21.0、npm 11.19.1，以及本机已审查的 Chrome。已有 fnm 的终端可运行 `fnm use 24.21.0`。Chrome 默认路径为 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，其他位置用 `CHROMIUM_PATH` 指定。Chrome 是宿主工具，复验时记录版本。

```bash
node --version
npm --version
python3.12 --version
bash tools/solana/check-local.sh
```

入口要求工作区干净、历史完整。它打印源提交和 tree，校验工具版本，通过 HTTPS 获取固定发行归档，从中读取所需编译器、链接器和头文件。构建器再次核对输入和两个 ELF 的预期摘要。脚本为本克隆准备 LiteSVM 和 Playwright，执行 `npm ci --ignore-scripts`，再调用现有的 `npm run test:solana:local`。任何一步失败会返回非零。按需单独运行准备命令或查看具体失败环节：

```bash
python3.12 -I tools/solana/prepare.py
npm ci --ignore-scripts
npm run test:solana
.checks/solana-svm/bin/python -I tools/solana/verify_svm.py
npm run build:web
node tools/solana/check-browser.mjs
```

## 使用已下载的发行文件离线复验

离线输入目录可放在检出之外。将已核验的发行文件按下表命名，三个 wheel 保留上游文件名放在其 `wheels/` 子目录。npm 缓存须已包含当前平台在 `package-lock.json` 中锁定的包，离线入口使用 `npm ci --offline`。执行时重新计算归档、wheel 和 ELF 身份，缺件或错件会中止。

| 相对路径 | 固定来源与身份 |
| --- | --- |
| `platform-tools-osx-aarch64.tar.bz2` | Anza v1.51，SHA-256 `a1e32b3137fe8199fa76da81c43ec0122bdbd27acf1279f38d8d265f7a6e6cb3`。[发行归档](https://github.com/anza-xyz/platform-tools/releases/download/v1.51/platform-tools-osx-aarch64.tar.bz2) |
| `solana-d9f20e951a06b61e4505da0955228020b96a8915.tar.gz` | Solana C SDK 对应源码，SHA-256 `9687abbd4f97ceb17f03fde6bc2ad61983c496c782c21be0423245dbc9225771`。[源码归档](https://codeload.github.com/solana-labs/solana/tar.gz/d9f20e951a06b61e4505da0955228020b96a8915) |
| `playwright-core-1.62.1.tgz` | 仓库从 [Playwright 工具链锁](../../planning/coverage-toolchain.lock.json) 读取 registry URL、SHA-256 及安装文件清单。 |
| `wheels/*.whl` | solders 0.26.0、typing-extensions 4.15.0 和 jsonalias 0.1.1。PyPI 发行 wheel 的 SHA-256 已列入 [LiteSVM 依赖锁](../../tools/solana/requirements-svm.txt)。 |

联网机器可用同版 Python 在 Apple Silicon 上预取 wheel：

```bash
python3.12 -I -m pip --isolated download --only-binary=:all: --require-hashes \
  --index-url https://pypi.org/simple -r tools/solana/requirements-svm.txt -d "$INPUTS/wheels"
```

在另一个完整的新克隆中复验：

```bash
bash tools/solana/check-local.sh --offline-inputs "$INPUTS"
shasum -a 256 .checks/solana-market/alphaforge_market.so .checks/solana-vault/alphaforge_vault.so
```

## 发行记录

将输出日志、命令退出码、实际 OS/CPU、Node/npm/Python/Chrome 版本、源提交和 tree、两个 ELF 摘要交给总控。用该源提交建立 C → R → S，独立复核由验收岗位在自己的克隆运行。Engineering checks 的 `contracts-m3-macos` 在 macos-15 上复用固定的 CPython 3.12.9，在原生合约检查通过后调用同一入口。该工作流订阅全部 pull request 和 merge group。GitHub 托管结果须引用实际 workflow run、job 和 checkout SHA。原有工程必需检查继续按仓库流程执行。

构建摘要和 VM 装载摘要须来自同一候选。若 VM 返回 `unexpected vault program image`，核对当前源是否同时包含 Vault C/构建器和匹配的 VM 适配器。缺少工具或固定输入时记录 BLOCKED；已运行的检查按退出码记录，后续未经执行的检查记录 NOT_RUN。
