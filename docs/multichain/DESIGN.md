# AlphaForge 多链多钱包与 Vault 设计

2026-12-12 · AF-MULTICHAIN · 本地模拟，设计与验收约定

## 本机使用

使用 Apple Silicon macOS、Node 24.21.0、npm 11.19.1、Python 3.12.9 和 Chrome。已准备好的独立检出在仓库根目录运行 `npm run demo:multichain`，打开 [多钱包组合页](http://127.0.0.1:4185/multichain.html)。默认 BSC 钱包 A 和 B 已选中。可以绑定 Solana 钱包 B，取消勾选 BSC 钱包 B，然后输入 120 并确认拆分。存入成功后切到取出，原路释放本金及相应 PASS。各浏览器可选择不同的模拟钱包，使用同一服务时共享余额和订单。待执行明细可重试或取消。

新检出按顺序准备本地工具。Forge 1.5.1、solc 0.8.31 和 OpenZeppelin 5.4.0 由合约目录的锁定工具校验。原生程序和浏览器驱动按 [Solana 构建说明](../solana/BUILD.md) 校验。依赖准备与下单分开，执行阶段使用已准备的本地文件。

```sh
fnm use 24.21.0
npm ci --ignore-scripts --no-audit --no-fund
python3.12 -I tools/solana/prepare.py
python3.12 contracts/script/bootstrap.py
python3.12 -I -c 'import runpy; runpy.run_path("contracts/script/pinned_dependency.py")["prepare"]()'
npm run test:multichain:local
npm run demo:multichain
```

本机服务只监听 127.0.0.1，使用当前独立检出的 `.data/multichain.sqlite`。组合页的绑定仅代表选择本地预置钱包，服务将同源客户端视为同一个模拟工作区成员。每个检出使用独立数据库。测试使用隔离临时数据库。

## 资金模型

组合页把多个已选择的钱包汇总成一个操作入口，每个钱包和策略拥有独立 Vault。一次意图仅操作一种策略、一个方向和一种结算资产 AF-USDC。现金与 PASS 按 1 比 1 配对。现金在两种策略间共享，TSLA PASS 和 AMZN PASS 分开记账。EVM 上 1 PASS 对应 10¹⁸ 个最小单位，Solana 为 10⁶，计划和账本以 10⁻⁶ 为单位。整数运算必须在明确上限内。

本地预设 A、B、C 每个网络的初始模拟现金和每个策略的 PASS 分别为 100、50、25。每一条链和规范化地址只登记一次。界面允许绑定和解绑模拟钱包、调整参与范围。绑定关系只影响展示和计划，解绑不得删除余额、撤销已提交订单或重新发放资产。两名用户选择同一来源时，账本以同一个来源核算。

| 网络 | 本地验证目标 | 执行器 |
| --- | --- | --- |
| BNB Smart Chain | 97 · tBNB | Forge EVM |
| X Layer | 1952 · OKB | Forge EVM |
| Solana | 本地 LiteSVM · SOL | 原生 SBF Vault |
| Ethereum | Sepolia 11155111 · ETH | Forge EVM |
| Hyperliquid | HyperEVM 998 · HYPE | Forge EVM |
| Robinhood Chain | 46630 · ETH | Forge EVM |

五种 EVM 配置使用现有通用 AlphaForgeVault、StrategyPass 和测试 USDC 合约。链 ID、地址、策略和操作均由服务端校验。旧 Robinhood 专属股票合约维持其原有边界。Solana 使用已验证的双程序及预置钱包。多人模拟使用服务端账本，原 solana.html 的个人 IndexedDB 继续独立运行。HyperCore L2 订单簿和 Robinhood Trading MCP 账户、购买力及持仓通过只读接口接入模拟响应。平台购买力、未结算资金、其他网络资产和个人演示余额均排除在可存金额外。

## 路由与确认

1. 用户选择网络上的模拟钱包、TSLA 或 AMZN、存入或取出及金额。预览显示每笔来源及剩余容量。
2. 钱包可存 = min(账面现金 − 所有策略待存现金，该策略未锁 PASS − 该策略待存 PASS)。可取 = 该策略可取本金 − 待取本金。取出在结算前不能增加可存额度。
3. 按容量降序，容量相等按稳定钱包顺序处理，取最短的足额前缀，末笔只取余数。最大 k 个容量之和是任意 k 笔的上界，因此本模型的笔数最少。例 A 100、B 50，存 120，A 100、B 20。真实总成本还取决于逐链报价。输入精度、选择重复、目标未知或额度不足时整单拒绝。
4. 服务端核对确认明细。预览发生变动时返回冲突，要求用户重新检查。预览不占用资产。

## 并发、幂等和恢复

共享 SQLite 写事务 BEGIN IMMEDIATE 包含读取当前余额、计算所有在途预占、检查订单标识、分配及写入全部子单。唯一订单 ID 绑定原始意图，重复 ID 同意图返回原进度，改金额、钱包、策略或方向必须拒绝。真实资产标识由网络、规范化地址与资产决定，不能使用浏览器、用户名、会话或昵称作为锁键。

每个子单从待执行转为已结算或已取消。耗时的本地 VM 验证在事务外运行。只有持有匹配订单、子单和原余额版本的回执能够在同一事务内结算并解除预占。两个进程同时拿到回执也只记账一次。局部失败保留已结算的子单，未完成额保持预占并可重试或明确取消。重启后按原订单恢复。取消与验证并发时，迟到结果不能修改终态。虚拟机验证无外部副作用。

本地约束覆盖共享此数据库的所有进程。未来多节点部署需使用共同的强一致账本和链上合约的余额、授权及序号检查。链上广播后处于未知状态的订单须先核验交易结果和最终性，再释放或重试。钱包所有权、真实 RPC、跨链桥、外部订单执行及真实托管均需独立验收和适用授权。

## 多链整合与升级选择

### 路由和数据边界

```mermaid
flowchart TD
    W[多钱包组合页] --> P[策略与分配预览]
    P --> A[订单 API]
    A --> R[原子预占与幂等检查]
    R <--> L[(共享账本)]
    R --> E[执行器路由]
    E --> V[五个 EVM 测试网络]
    E --> S[Solana LiteSVM]
    V --> C[逐笔核对回执]
    S --> C
    C --> L
    H[HyperCore 订单簿] --> O[只读平台视图]
    B[Robinhood 券商] --> O
    O --> W
```

组合层只接受钱包登记键和用户意图。计划在服务端使用固定网络清单重新生成，客户端不能指定 RPC、合约地址、余额、手续费或执行程序。不同 EVM 网络可以使用相同的地址，资产归属必须包含链标识。同一链上的同一地址由服务端唯一登记。跨链存入 120 的含义是两笔独立入仓，例如 BSC 入账 100、Solana 入账 20。成功总额随回执推进，待处理金额独立保留。

引入新网络时先登记不可混淆的链身份、原生币、资产精度和可用操作，再提供校验器、固定测试输入、存取款回执映射和失败测试。EVM 的钱包地址相同不代表合约部署相同。真实网络启用前须分别核验合约地址和字节码、代币合约或 mint、最终性及重组处理。真实用户还需对每个钱包分别证明控制权和授权额度。单链模拟器的内部账户和多钱包服务端账本禁止互相推导余额或自动合并。

### 架构选择

| 方案 | 防止超额占用的依据 | 故障边界 | 适用情况 |
| --- | --- | --- | --- |
| 单进程内存与浏览器账本 | 各页面只看自己的状态 | 重启或不同进程会丢失并发约束 | 个人离线演示 |
| 模块化服务与单机共享 SQLite | 同一数据库的写事务和版本校验 | 重启后可读原订单，VM 故障可分笔恢复 | 当前多钱包模拟版 |
| 多节点 API、事务数据库与分链执行器 | 同一强一致交易账本、行锁、唯一凭证、链上限额 | 每条链独立暂停或重放，持续对账 | 写锁等待、跨主机部署或链上异步结算成为实际需求时 |

当前选第二种。余额决策只经过一个权威写入点。计算和虚拟机执行放在写事务外，缩短持锁时间。数据库写入承载最终校验。网络模拟的耗时或执行顺序不能决定余额归属。共享账本前提是所有进程打开同一个本地文件，多个独立副本之间没有此保证。

升级时先测量订单预占延迟、写锁等待、重放率、最长待处理时间和对账差额。外部执行需要事务发件箱与逐笔结果收件箱，订单同一次提交保存预占和发件记录。执行器按链、付款钱包和子单去重，租约过期只能恢复核对，不能直接重发。EVM 跟踪发送方、nonce、替代交易及最终区块，Solana 跟踪签名、区块哈希有效期和确认级别，最终核对链上余额与锁仓。任何差额先冻结受影响来源。多节点阶段可迁移至 PostgreSQL，按钱包键稳定排序加行锁，在同一事务保留资金与出站意图。缓存只做读取加速。

### 共享流动性的边界

统一预算可以在各链之间分配，但只有指定链上已到位、已授权且未被其他订单消耗的资金才能使用。真正共享流动性还需要清算或跨链传输。若以后引入资金调拨，应将源链扣款、在途资金和目标链入账建成互斥状态，目标入账前不增加可用额度，失败时依据结算证据处理。交易平台的可购买额度也需要独立的账户和结算规则。跨链桥和真实资产清算不属于本地版本。

## 分工与验收

Macbeth01 总控集成及 HTTP 服务。02 负责数据库。03 负责 EVM。04 负责界面。05 独立验收。06 负责平台数据接口。07 负责分配。08 负责 Solana。各自独立检出、独立运行数据和依赖，保留作者与来源，以 C 源码、R 实测清单、S 看板快照交付。

验收需实际覆盖六个网络的存取、100 + 20 拆单、六进程竞争 100 PASS、两种策略抢同一现金、重复请求、局部失败续跑、取消与迟到结果竞态、重启恢复、浏览器多窗口一致性和原 Solana 回归。仅在完整冻结后由 05 独立判定。

## 接口资料

[BNB](https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/) · [X Layer](https://web3.okx.com/onchainos/dev-docs/xlayer/developer/build-on-xlayer/network-information) · [Solana](https://solana.com/developers/docs/references/clusters) · [Ethereum](https://ethereum.org/developers/docs/networks/) · [HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm) · [Robinhood Chain](https://docs.robinhood.com/chain/connecting/) · [HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) · [Robinhood Trading MCP](https://robinhood.com/us/en/support/articles/trading-with-your-agent/)
