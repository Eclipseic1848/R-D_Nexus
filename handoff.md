# 研枢工程交接

**核对日期：2026-11-23（本机日期）**
**工程根目录：** F:\new branch\R&D_Nexus
**远端：** https://github.com/Eclipseic1848/R-D_Nexus

## 接手先做

1. 阅读本文件和 [AGENTS.md](AGENTS.md)。AGENTS.md 是当前工程规范和用户确认的设计要求。
2. 先运行 `git status --short --branch`，再查 `git log --oneline -5 main` 和远端 main；以实际提交和运行中的服务为准。
3. 本机、服务器和 8080 的当前版本见第 2、3 节。服务器信息按本次核对记录，后续可能变化，操作前重新核实。
4. 不要重置、清理或覆盖未提交内容；不要提交密码、模型密钥、生产数据库或真实附件。

## 1. 项目与当前任务

研枢是公司内网多人使用的研发中心管理平台，覆盖需求、产品、项目、任务、测试、交付、质量和经营。技术栈为 React、Vite、Node.js、SQLite 和 CoreMind。助手归属实际业务模块，沿用登录账号的权限和数据范围；助手提案须经有权限人员确认后才形成业务记录，来源和办理过程可回查。

**当前阶段：** UI/UX 整改 Issue #55 及 #56–#64 已全部完成、部署并关闭。当前开放重点为 #53 业务助手试点场景；合成样例已跑通，真实业务样例验收待提供。#2 总路线图已于 2026-11-23 核对并关闭；后续业务试点由 #53 跟踪。

## 2. 代码与运行状态

- 本机仓库工作树为 `F:\new branch\R&D_Nexus`。该工作树当前分支为 `codex/business-assistants`，不要依赖它判断最新代码；以 `main` 为准。
- UI/UX 整改提交（均已合入 main）：

| Issue | 提交 | 内容 |
| --- | --- | --- |
| #56 | ab17e2b | 保存回执、并发编辑恢复 |
| #57 | 0e74d37 | 日报与周报草稿 |
| #58 | 06b0fbf | 网络与链接异常、键盘附件 |
| #59 | 6510779 | 移动办理与键盘导航 |
| #60 | f33df31 | 列表来路、待办与搜索 |
| #61 | bbfb2fb | 提测结束与项目结项 |
| #62 | b7ffdc3 | 反馈来源、签收原件、预算入口 |
| #63 | 61cbd7a | 账户、名册、导入预检、审计回查 |
| #64 | adeb7d4 | 状态、品牌、控件、首屏加载 |

- #53 合成样例提交：0308c1b 知识检索助手；aa016c7 合同与报价差异；edaef77 期间成本、申报期限、经营简报；d4b636f Excel 业务导入。
- 本机 `main` 与 `origin/main` 在最近一次核对时一致；文档提交后以 `git rev-parse main origin/main` 为准。
- UI/UX 整改使用的独立工作树（integration、drafts、navigation、lifecycle）已合并，工作树干净；不要再从这些分支出新改动，直接在 main 的主题分支开发。

## 3. 服务器与发布

- 服务器：`192.168.131.111`，Ubuntu，OpenSSH 9.6。开发账号由用户掌握，密码不入库；SSH 连接方式见用户本地 WindTerm 或私密配置。
- 正式站：`http://192.168.131.111:8080/`，systemd 服务 `rd-nexus`，工作目录为符号链接 `/srv/rd-nexus/current`，指向 `/srv/rd-nexus/releases/<commit>`。
- 最近一次部署提交：`d4b636f`（代码；本次文档提交不改变运行版本）。
- 服务器无法直连 GitHub。发布流程为：本机 `git bundle create <bundle> main` → SFTP 上传到 `/home/opsuser/rd-main.bundle` → 执行 `/home/opsuser/deploy-8080.sh <commit>`。
- `deploy-8080.sh` 行为：克隆 bundle 到新发布目录、复用旧 `.venv` 与 `node_modules`、修正 `server/data/schema.json` 行尾、构建、全量测试；通过后才停服、备份、切符号链接、启动并回读 `/api/session`。失败不动线上或自动回滚。
- 脚本会把新发布目录的 `.venv/bin` 加入测试 PATH；改动脚本时保持这一点，否则 Python 依赖测试会失败。
- 开发预览：服务器 `~/rd-nexus-dev`，Vite 监听环回 4187，Node watch 监听环回 4188；用户经 WindTerm 转发在 `http://127.0.0.1:14187/` 访问。该检出已同步到 `d4b636f`，保留 3 个未跟踪文档。
- 正式库 `/var/lib/rd-nexus/work`；配置 `/etc/rd-nexus/work.env`（含 DeepSeek 密钥，不提交）。备份在 `/srv/rd-nexus/backups/<时间戳>`。

## 4. 数据、备份与验证

- 自动化测试：本机 `npm test` 当前 216 项全部通过；`npm run typecheck`、`npm run build`、`npm run test:sites` 通过。
- 每次正式发布前停服并备份；`deploy-8080.sh` 已内置该步骤。回退时把 `current` 符号链接切回旧发布目录并启动服务。
- 生产数据不得用于自动化或破坏性验收。需要隔离验证时使用独立数据目录和测试账号。

## 5. 待办与已知未复验项

- #53 真实样例验收：需业务负责人提供脱敏知识资料、合同/报价、期间成本数据或 Excel 模板，以及期望结果；按提问、经办、核对和只读岗位记录验收。
- 各已关闭 UI/UX 议题保留了未由开发方在浏览器复验的操作项，见对应 Issue 关闭说明；页面复验发现问题按议题重开。
- #53 尚未实现：知识条目附件内文检索、模型生成摘要、真实业务文档问答。
- #53 仍是唯一开放议题；真实样例验收后才能关闭。

## 6. 不能重踩的坑

- **不丢现有工作。** 服务器 dev 检出和用户本机可能有未跟踪文档；不要清理或覆盖。
- **不混淆版本。** main、服务器发布目录、dev 检出和 8080 各自独立；以提交号和 `readlink -f /srv/rd-nexus/current` 核实。
- **不是热更新。** 8080 是构建产物，发布需重新构建并切换；浏览器需刷新。14187 才是 Vite 热更新。
- **schema 行尾。** `server/data/schema.json` 的本体校验依赖 CRLF 字节；Linux 检出后若为 LF，需转回 CRLF 再构建，`deploy-8080.sh` 已自动处理。
- **数据隔离。** 正式库、附件和 CoreMind 会话不得复制到测试或提交到 Git。
- **助手不能代替审批。** 提案须由授权人确认；状态、证据、操作人和来源按真实业务关联。
- **不虚构成熟度。** 仅本地测试通过时，不写成已上线或已验收。

## 7. 常用入口

- 前端：src/App.jsx、src/PlatformPages.jsx、src/ManagementWorkspace.jsx、src/BusinessDetail.jsx。
- 助手：server/assistant.mjs、server/analysis-workspace.mjs、server/coremind-runtime.mjs；知识检索与试点场景新增能力在 `server/assistant.mjs` 的 `definitions` 与 `assistantReply` 分支。
- API、权限与业务规则：server/index.mjs、server/store.mjs、server/work-database.ts、server/provenance.ts、server/workflows.mjs。
- 服务器部署与协同开发：[docs/服务器部署与协同开发.md](docs/服务器部署与协同开发.md)、[docs/研枢服务器部署与协同开发简明手册.docx](docs/研枢服务器部署与协同开发简明手册.docx)。
- 本机运行与恢复：[docs/开发与运行.md](docs/开发与运行.md)、[docs/本机部署与恢复.md](docs/本机部署与恢复.md)。
- 业务与模型覆盖：[docs/功能与模型覆盖.md](docs/功能与模型覆盖.md)；账号权限：[docs/账号与权限.md](docs/账号与权限.md)；助手建设方案：[docs/业务管理智能体助手建设方案.md](docs/业务管理智能体助手建设方案.md)。
