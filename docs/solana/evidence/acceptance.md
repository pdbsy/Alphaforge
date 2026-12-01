# AlphaForge Solana 本地验收

源码 C 为 `78d1549ecd1bbfc73b3481b4bc6f1f7b9dc376df`，清单 R 为 `944adb27dc9e8118fef2b2b1f03b984a93720745`。本页从[实测清单](manifest.json)生成。

| 检查 | 结果 | 实测摘要 |
| --- | --- | --- |
| 真实 Chrome、跨标签页拒绝及重启恢复 | PASS | Chrome: SOL buy, SPL receipt, claim replay, stale-tab refusal, TSLA mint, Vault deposit, owner isolation and withdrawal after full browser restart passed. |
| 原生 Solana VM 回放 | PASS | 11 unsigned transactions simulated, 22 instructions, 64 balances reconciled after every step; SPL precision and native Vault rejection checks passed. |
| SBF 字节级重建 | PASS | AlphaForge Vault SBF SHA-256 a1d2b25fff9ebdf096a65de355056241201fb102917d26317dea9ffa50e2a442 |
| Solana 单测 | PASS | ℹ pass 5 |
| 既有回归子集 | PASS | ℹ pass 30 |
| 全仓类型检查 | PASS | 进程退出 0 |
| 全仓 lint | PASS | 进程退出 0 |
| 全仓格式 | PASS | All matched files use Prettier code style! |
| Web 构建 | PASS | ✓ built in 234ms |
| 秘密基线 | PASS | Secret baseline passed: 1279 tracked/unignored files; ignored local .env and binary files are outside coverage. |
| 公开元数据 | PASS | Public metadata baseline passed: 1279 bounded repository files; no prohibited operational profile. |
| 规划一致性 | PASS | Planning artifacts verified: 3 files match planning/roadmap.json. |
| 既有供应链门禁 | FAIL | Invalid supply-chain state: license admission expired |
| 既有管理看板 | FAIL | Management dashboard build failed: RECORDED_GIT_BRANCH_MISMATCH |

原生程序 SHA-256 为 `a1d2b25fff9ebdf096a65de355056241201fb102917d26317dea9ffa50e2a442`。Solana 市场上层规则在本地账本中执行；现金 Vault 在 VM 中调用编译后的程序。

全仓放行为 **BLOCKED**。供应链门禁中的 tslib 2.7.0 许可准入于 2026-11-01 到期。既有管理快照绑定另一分支；其标准采集包含签名用例，本轮未执行。独立验收、远端 CI、公共链均为 **NOT_RUN**。

原始日志随本地交付保存在 `.checks/solana-acceptance/78d1549ecd1bbfc73b3481b4bc6f1f7b9dc376df/`。
