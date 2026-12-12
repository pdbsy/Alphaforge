# AlphaForge 多链多钱包与 Vault 设计

2026-12-12 · AF-MULTICHAIN · 本地模拟，设计与验收约定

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

## 分工与验收

Macbeth01 总控集成及 HTTP 服务。02 负责数据库。03 负责 EVM。04 负责界面。05 独立验收。06 负责平台数据接口。07 负责分配。08 负责 Solana。各自独立检出、独立运行数据和依赖，保留作者与来源，以 C 源码、R 实测清单、S 看板快照交付。

验收需实际覆盖六个网络的存取、100 + 20 拆单、六进程竞争 100 PASS、两种策略抢同一现金、重复请求、局部失败续跑、取消与迟到结果竞态、重启恢复、浏览器多窗口一致性和原 Solana 回归。仅在完整冻结后由 05 独立判定。

## 接口资料

[BNB](https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/) · [X Layer](https://web3.okx.com/onchainos/dev-docs/xlayer/developer/build-on-xlayer/network-information) · [Solana](https://solana.com/developers/docs/references/clusters) · [Ethereum](https://ethereum.org/developers/docs/networks/) · [HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm) · [Robinhood Chain](https://docs.robinhood.com/chain/connecting/) · [HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) · [Robinhood Trading MCP](https://robinhood.com/us/en/support/articles/trading-with-your-agent/)
