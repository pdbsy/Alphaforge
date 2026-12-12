# AlphaForge Solana 本地版验收

macOS ARM64 本地版已通过 Solana 功能验收。全仓发布仍为 **BLOCKED**。

## 原生结算

- 候选源码 C 为 `9f781c4d32b9b7fdafda3acf5237c52512860751`，实测清单 R 为 `ae61af0beb0fca143976e704485dbe228cae49a2`。本页根据 R 中的[命令、退出码和日志摘要](native-manifest.json)生成。
- Solana 单元测试通过 6 项。LiteSVM 实际模拟 59 笔无签名交易，每笔对账 64 个账户及市场控制状态，另验证 61 个拒绝结果。单笔计算单元范围为 14,798 至 25,996。
- 使用固定工具分别重建市场与 Vault，得到预期 ELF 哈希。Chrome 经过同源回环服务实际调用 VM，走通领取、认购、售罄开盘、SOL 买卖、存取、钱包隔离及浏览器重启。模拟失败、回执不一致和跨标签页过期报价均保留原账本。
- 全仓类型、lint、格式、Web 构建、秘密基线、公开元数据、规划与 Macbeth 来源校验通过。固定 Node 24.21.0、npm 11.19.1、Python 3.12.9 和 solders 0.26.0。

## 旧版与共用模块回归

下表采用每一组最后一次完整运行，分组共覆盖 160 个不同的测试文件。Solana 单测及原生场景单独计数。

| 范围 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| 市场、钱包、服务与恢复 | 969 | 1 | 0 |
| 工程、依赖和 UI 来源 | 462 | 6 | 0 |
| 管理、历史与证据 | 344 | 0 | 3 |
| 浏览器和工程工具 | 103 | 0 | 0 |
| 本地进程管理 | 10 | 0 | 0 |
| 合计 | 1888 | 7 | 3 |

仓库的 tslib 2.7.0 与 Uniswap V3 制品准入于 2026-11-01 到期。Solidity 离线构建成功后，真实制品资格测试在 V3 准入处被拒绝。复核确认 tslib 包的 SHA-512 及 V3 三个制品的 SHA-256 均与已批准版本一致。本轮保留原到期时间。三项 Windows 专用回归在 macOS 跳过；其他跳过项以清单中的运行记录为准。

旧版全仓 `npm test` 和标准管理采集包含签名用例，整体执行状态为 **NOT_RUN**。现有通用管理看板仍绑定历史分支，`management:check` 返回 `RECORDED_GIT_BRANCH_MISMATCH`。本轮本地验收按独立的 C、R、S 记录。独立员工签收、远端 CI、公共链部署均为 **NOT_RUN**。

## 交付与复验

`npm run test:solana:local` 执行 Solana 单测、原生 VM、Web 构建及真实浏览器验收。`npm run demo:solana` 启动产品。永久工作区的构建输入保存在 `.checks/solana-build-inputs/llvm` 和 `.checks/solana-build-inputs/sdk`。原始日志目录为 `.checks/solana-acceptance/9f781c4d32b9b7fdafda3acf5237c52512860751/`，前一候选的日志也按其提交单独保留。

本版以本地 fixture 钱包和行情执行市场与现金 Vault。股票仓位执行器、真实钱包签名及公共链结算未纳入本版。[功能和执行边界](../README.md) · [岗位任务卡](../TEAM.md)
