# Hindsight 长期记忆

研枢通过 [hindsightai/hindsight](https://github.com/hindsightai/hindsight/releases/tag/v1.3.1) 及其官方 TypeScript 客户端 1.3.1 写入、召回和删除长期记忆。Node.js 服务使用登录账号和原知识发布记录计算可访问的记忆库。CoreMind 仍负责助手执行。现有 CoreMind 记忆网关在启动时绑定有限的固定记忆库，研枢的账号和部门会随业务变化，因此采用官方客户端直连。

## 服务配置

按 [Hindsight 官方部署说明](https://hindsight.ai/oss/developer/installation) 部署 1.3.1，正式环境使用独立 PostgreSQL。研发验证可安装 `hindsight-api-slim[embedded-db,local-onnx]==1.3.1`，监听服务器环回地址。已确认文字按 chunks 入库并采用支持中文的嵌入模型。服务器实际验证使用 BGE-M3 ONNX 和 RRF；向量保持在 Hindsight 服务侧。

研枢服务环境配置 `RD_NEXUS_HINDSIGHT_URL`、固定的 `RD_NEXUS_HINDSIGHT_NAMESPACE` 和运行环境使用的 `RD_NEXUS_HINDSIGHT_API_KEY`。各环境使用独立命名空间，恢复时沿用原命名空间。执行 `node scripts/memory/check-hindsight-memory.mjs` 核对版本、中文写入、换问法召回、隔离、更正和遗忘。验收记录只登记测试标识和状态。

## 首次导入与恢复

首次上线时用已确认的最新研枢工作库，暂停记忆写入后，运行 `node scripts/sync-hindsight-memory.mjs --work <工作库目录>`，逐条同步并核对报告。恢复时保留最新工作库及无正文遗忘回执，依据同一命名空间恢复 Hindsight PostgreSQL 到独立实例。用最新工作库运行同一命令并加 `--restore-hindsight`，重放删除及撤回，再投影当前有效版本。核对更正、遗忘及共享撤回后再启用恢复环境。

备份沿用研枢工作库流程，并在同一停写窗口用 PostgreSQL 的 `pg_dump -Fc` 备份 Hindsight。演练先用 `pg_restore --exit-on-error --single-transaction` 恢复到新库。只有旧工作库时，须先恢复最新的记忆操作和授权记录，避免重新投影过期数据。应用保留知识原文和操作记录，用 Hindsight 的实际返回决定候选记忆，并在进入模型前确认版本与访问权限。
