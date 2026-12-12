# AlphaForge Solana 岗位与任务卡

目标仓库为 `pdbsy/Alphaforge`。起点为上游 `master` 的 `df7d200e09a31551180ff106d160f3b4ba897b7a`。本轮用户已授权 Macbeth02–08 开工，由 Macbeth01 总控。04、05、07、08 各在独立聊天接收任务，05 在自己的独立检出对指定版本签收。Darwin 保持停用。原 QuantInfra 聊天和历史 M3 员工登记仅供核对历史。

| 员工 | 当前任务卡 | 本轮职责范围 | 交付和验收条件 |
| --- | --- | --- | --- |
| Macbeth01 总控与集成 | SOL-01 交付本地版 | 集成分支、README 与本目录 | 固定源提交，汇总运行结果、阻塞及独立复核状态 |
| Macbeth02 协议与账本 | SOL-02 股票账本、原生指令与集成归属 | `packages/solana/src/accounts.ts`，协议测试 | 资产单位与守恒、仓位成本和授权、完整 Git 来源校验 |
| Macbeth03 Solana 与 Vault | SOL-03 实现原生股票 Vault | `programs/solana-vault/`，`packages/solana/src/vault.ts` | 双策略托管、委托、盈亏结算与 VM 实测 |
| Macbeth04 产品与前端 | SOL-04 走通交易和恢复 | `apps/web/solana.html`，`apps/web/src/solana/` | 真实浏览器完成下单、切换钱包和重启后回读 |
| Macbeth05 独立验收 | SOL-05 审核同一候选提交 | `docs/solana/reviews/05/` | 在独立环境复跑成功和拒绝路径，独立出具结论 |
| Macbeth06 工程门禁 | SOL-06 修复全仓依赖准入与公告门禁 | `tools/solana/` 中的构建与验证，根依赖、CI 由 06 协调 | 核对编译器、锁文件、指令回放和源提交绑定 |
| Macbeth07 市场与策略 | SOL-07 验证两种策略的仓位与授权边界 | `programs/solana-market/`、市场指令与撮合测试 | 两策略隔离、分批成本分摊、收益和亏损退出、授权上限 |
| Macbeth08 运行隔离 | SOL-08 交付独立检出准备与原生 CI | 运行隔离测试与 `docs/solana/reviews/08/` | 固定输入构建、准备专属依赖、在干净检出实际复跑 |

01 的交付分支为 `macbeth01/AF-SOLANA-MARKET`。02–08 各使用 `macbethNN/solana-market`。先前版本的 `codex/alphaforge-solana-local` 和各岗位 `solana-local` 分支保留供查验。每人使用自己的 AlphaForge-Solana checkout、node_modules、浏览器 profile、数据库、链状态和日志。收到任务卡后先记录实际仓库、分支、工作树状态、基线 SHA 和工具版本。跨岗位文件由 01 确定单一写者后交接。

交付须列出变更路径、实际运行命令、退出码、完整提交、fixture 与真实执行组件，并分别标记 PASS、FAIL、BLOCKED、NOT_RUN。05 复核结果与 06 工程检查分别归档。分支和任务卡本身不构成收件、开工或审批准入。
