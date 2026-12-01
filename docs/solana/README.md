# AlphaForge · Solana 本地版

本版在 macOS ARM64 上完成验证。首次使用请先按下方步骤重建两个原生程序，安装固定的 Python 3.12.9 模拟器环境，再使用仓库指定的 Node 24.21.0 和 npm 11.19.1 启动。已准备好的 checkout 可直接执行第二条命令。

```sh
npm ci --ignore-scripts
npm run demo:solana
```

打开 [Solana Market](http://127.0.0.1:4183/solana.html)。选择 Alice，在 AMZN 页使用 1 SOL 试买，再选择 Claim credits。切到 TSLA，选择 Mint 和 AF-USDC，认购 20 PASS，然后 Deposit 12。切换到 Bob 可以检查钱包隔离，切回 Alice 可 Withdraw 12。完整关闭浏览器后，使用同一浏览器 profile、主机名和端口重新打开以读取历史。Launch tester 已有 250,000 个模拟 AF-USDC，可用于测试最后一笔认购和开盘。

| 功能 | 执行位置及假设 |
| --- | --- |
| SOL、AF-USDC 和策略 PASS | SOL 按九位 lamports 计量，两种 SPL PASS 和 AF-USDC 使用六位，金额限制为 u64。每种 PASS 初始供给为 1,000,000。账户为预初始化的本地 fixture。 |
| TSLA 发行 | 500,000 PASS 公开认购，每枚 0.5 AF-USDC。剩余 500,000 枚和 250,000 AF-USDC 配成流动池，售罄后交易开放。AMZN 从已开盘的独立资金池开始。 |
| SOL 与 AF-USDC 交易 | 浏览器复用原仓库 AMM 报价，原生市场程序独立核对 0.30% 手续费、舍入后的精确成交量、最低输出、发行上限和领取记录。程序使用 PDA 通过 System 与 SPL Token CPI 调拨预置储备。独立兑换储备固定按 1 SOL 兑 100 AF-USDC 换算。 |
| 现金 Vault | 每 1 AF-USDC 本金配 1 枚同策略 PASS。AlphaForge SBF 程序按钱包与 PASS mint 派生 PDA，检查用户 signer、两类 mint、代币账户所有者和托管权限。存取分别通过一次原生指令内的两次 SPL CPI 原子结算。 |
| 状态 | 页面用 IndexedDB 保存在当前浏览器，包括余额、领取标记和最近 40 条回执。跨标签页提交校验市场版本。提交时，同源回环服务在新的 LiteSVM 中恢复本次状态，执行原生程序，逐项核对 64 个账户与发行、兑换和领取状态。浏览器仅在实际回执与预览一致并通过版本检查后记账，回执显示实际消耗的计算单元。 |

本版覆盖公开 fixture 钱包、预置 SPL 账户、交易和现金 Vault。股票仓位、策略执行器、验证邮箱、公网钱包连接、部署及真实资金路径均在此本地版本范围之外。程序固定为 fixture 的 mint。VM 关闭签名验证，使用空签名和单独的测试费账户，账户余额核对剔除预置免租额。程序对交易账户的 signer 标记仍执行检查。

当前候选的范围和执行结果见[原生市场验收记录](evidence/native-acceptance.md)。早期现金 Vault 版本的证据保存在同一目录。

## 离线验证

先按下节重建市场和 Vault，或使用同一源提交已生成并校验过的两个本地 ELF。

```sh
npm run test:solana
npm run typecheck
npm run build:web
python3.12 -m venv .checks/solana-svm
.checks/solana-svm/bin/python -m pip --isolated install --require-hashes --only-binary=:all: --index-url https://pypi.org/simple -r tools/solana/requirements-svm.txt
.checks/solana-svm/bin/python -I tools/solana/verify_svm.py
```

依赖准备阶段下载三个固定 wheel。VM 运行本身只访问本地文件。固定的三个包为 solders 0.26.0、typing-extensions 4.15.0 和 jsonalias 0.1.1。发布文件的 SHA-256 记录在锁定清单中。[solders 发布页](https://pypi.org/project/solders/0.26.0/) · [Solana 账户与地址](https://solana.com/docs/core/accounts/account-structure) · [SPL Token 转账](https://solana.com/docs/tokens/basics/transfer-tokens)

浏览器复验使用仓库锁定的 Playwright Core 1.62.1。将仓库已核准的包解包在 `.checks/solana-browser/package`，执行 `node tools/solana/check-browser.mjs`。脚本校验 111 个文件的身份，再启动单独的 Chrome profile 和同时提供产品页面和本地 VM 的回环 HTTP 服务。可通过 `CHROMIUM_PATH` 指定本机 Chrome。环境就绪后，`npm run test:solana:local` 一次执行 Solana 单测、双程序 VM 回放、网页构建和真实浏览器验收。

## 重建原生市场和 Vault

程序源文件为 `programs/solana-market/market.c` 和 `programs/solana-vault/vault.c`。已验证的编译环境为 ARM64 macOS。使用下列两个固定归档，分别核对 SHA-256 后解压。

| 构建输入 | SHA-256 |
| --- | --- |
| [Anza platform-tools v1.51 macOS ARM64](https://github.com/anza-xyz/platform-tools/releases/download/v1.51/platform-tools-osx-aarch64.tar.bz2) | `a1e32b3137fe8199fa76da81c43ec0122bdbd27acf1279f38d8d265f7a6e6cb3` |
| [Solana C SDK 所在源码归档](https://codeload.github.com/solana-labs/solana/tar.gz/d9f20e951a06b61e4505da0955228020b96a8915) | `9687abbd4f97ceb17f03fde6bc2ad61983c496c782c21be0423245dbc9225771` |

```sh
python3.12 -I tools/solana/build_vault.py --market /path/to/platform-tools/llvm /path/to/solana/sdk/sbf/c
python3.12 -I tools/solana/build_vault.py /path/to/platform-tools/llvm /path/to/solana/sdk/sbf/c
```

构建器逐项核对编译器、链接器、头文件和链接脚本，并将产物写入 `.checks/solana-market/` 和 `.checks/solana-vault/`。市场 ELF 的 SHA-256 为 `126524954ef5ee1eb0ad7a5b40a9125315a619e63d28c1dd7f6cf90eefcbba3c`，Vault 为 `a1d2b25fff9ebdf096a65de355056241201fb102917d26317dea9ffa50e2a442`。独立验收按[员工任务卡](TEAM.md)记录。
