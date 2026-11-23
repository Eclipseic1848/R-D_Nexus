# 研枢工程交接（零上下文版）

**核对日期：2026-11-23（本机日期）**
**工程根目录：** F:\new branch\R&D_Nexus
**远端：** https://github.com/Eclipseic1848/R-D_Nexus
**当前分支：** main（根工作树干净，已与 origin/main 同步）

## 0. 接手先做

1. 读本文件和 [AGENTS.md](AGENTS.md)。AGENTS.md 是工程规范和用户确认的设计要求。
2. 运行 `git status --short --branch`、`git log --oneline -5`、`git rev-parse main origin/main`。以实际提交、运行服务和 Issue 状态为准，不要依赖本文件中的短期状态。
3. 打开 GitHub Issue #78（2026-11-23 代码审查整改跟踪），它是当前代码改进的总清单；#53 是当前唯一业务试点议题。
4. 不要重置、清理或覆盖未提交内容。不要提交账号密码、模型密钥、生产数据库或真实附件。

## 1. 我们在做什么

研枢是公司内网多人使用的研发中心管理平台，覆盖需求、产品、项目、任务、测试、交付、质量和经营。技术栈：React 19 + Vite 6 + Node.js 22 + SQLite（`node:sqlite`）+ CoreMind。

当前工作分两条线：

- **业务助手试点（#53）**：按业务负责人提供的真实样例选择后续助手场景。已完成知识检索和五个合成样例场景，真实样例验收未完成。
- **代码审查整改（#65–#77，总跟踪 #78）**：2026-11-23 完成全面代码审查，形成 13 个改进 Issue。没有 Critical 级问题，1 个 High（Excel 导入类型转换）。

UI/UX 整改（#55 及 #56–#64）已经全部完成、部署并关闭；总路线图 #2 已关闭。

## 2. 已完成的内容

### 2.1 UI/UX 整改（已关闭、已部署）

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

### 2.2 业务助手与导入（#53，合成样例完成）

- 知识检索助手：检索本人可见的知识条目、经验教训、论文，返回原文要点和引用；无依据时明确说明；不查附件正文。
- 合同与报价差异助手：按同一客户比对报价行与合同义务的数量、单位、服务期限、条款文字；不比较单价、币种、税口径。
- 期间成本助手：按期间汇总已确认成本与分摊，与同期间确认预算比对；存在分摊重复计算风险（#72）。
- 申报期限助手：列出 30 天内到期和逾期的未完成成果申报，只用 `internalDueOn`。
- 经营简报助手：本月指标观测、目标、在管项目；只按 `recordedAt` 月份统计。
- Excel 业务导入：数据管理页支持 `.xlsx`，按“编号、业务类型、名称、业务字段中文名”表头转换为记录后走现有预检。**数字、数组、日期字段未做类型转换，大多数业务记录会被预检拒绝（#65，High）。**

提交：0308c1b、aa016c7、edaef77、d4b636f、1ee0dce（完成输入修复）。

### 2.3 关键修复

`f558a23`：修复页签、列表筛选、页码、搜索点击无反应。根因是 `src/App.jsx` 内审计变量 `history` 遮蔽浏览器 `history`，`updateParams` 调用 `history.replaceState` 抛 `TypeError`。已改为 `window.history.replaceState(window.history.state, ...)`，部署并浏览器复验通过。这与 Issue #68（缺 ESLint/UI 测试）直接相关。

### 2.4 文档

`main` 已包含完整文档：AGENTS.md、handoff.md、docs/功能与模型覆盖.md、docs/开发与运行.md、docs/本机部署与恢复.md、docs/账号与权限.md、docs/服务器部署与协同开发.md、docs/业务管理智能体助手建设方案.md、docs/研枢服务器部署与协同开发简明手册.docx。

## 3. 当前运行状态（2026-11-23 核对）

- 本机 `main` 与 `origin/main`：本文件提交前核对为 `f558a23`；文档提交后 main 会多一个文档提交，8080 仍运行 `f558a23`。以 `git rev-parse` 和 `readlink -f /srv/rd-nexus/current` 为准。
- 正式站：`http://192.168.131.111:8080/`，systemd 服务 `rd-nexus`，`/srv/rd-nexus/current` 指向 `/srv/rd-nexus/releases/f558a23…`，服务 active。
- 服务器 dev 检出：`~/rd-nexus-dev`，HEAD `f558a23`，仅剩未跟踪的 `解压后先读.txt`；Vite 4187、Node watch 4188 运行中，用户经 WindTerm 转发在 `http://127.0.0.1:14187/` 访问。
- 正式库：`/var/lib/rd-nexus/work`；配置 `/etc/rd-nexus/work.env`（含 DeepSeek 密钥，不提交）。
- 自动测试：216 项全部通过；`npm run typecheck`、`npm run build`、`npm run test:sites` 通过。
- 构建体积：主入口 `index-*.js` 约 248.9 kB（gzip 74.3 kB），react 193.8 kB，icons 22.3 kB；平台页、工作助手按路由分包。

### 3.1 生产库中的试用样例数据（可删除）

2026-11-23 经用户同意创建，名称均含“试用样例”：

- 客户：试用样例客户、试用样例客户二
- 产品：试用样例产品；版本：试用样例版本
- 报价：试用样例报价；明细：服务器、实施服务
- 合同：试用样例合同；义务：服务器、培训服务
- 结果申报：试用样例成果申报
- 指标：试用样例月度收入、试用样例本月收入观测；目标：试用样例收入增长目标
- 知识：Excel 导入编码错误（试用样例）（`KnowledgeItem-a90f9503-abde-4a5f-a0db-be1db3cf1810`）

重复的报价明细和指标观测已删除到回收站。删除样例时按业务规则处理，不要直接改数据库。

## 4. 当前卡点

1. **#53 真实样例缺失**：需要业务负责人提供脱敏知识资料、合同/报价、期间成本数据或 Excel 模板，以及 5–8 个问题或期望结果。没有样例不预设更多功能。
2. **#65 High 未修复**：Excel 导入类型转换。修复前不能把 Excel 导入描述为可用。
3. **代码审查整改未开始**：13 个 Issue（#65–#77）均开放，#78 是跟踪清单。
4. **UI 交互没有自动化回归**：现有 UI 测试只做 SSR 字符串断言；页签 regression 靠人工发现（#68）。
5. **部分已关闭议题仍有未由开发方浏览器复验的操作项**：见各 Issue 关闭说明，页面复验发现问题按对应 Issue 重开。

## 5. 下一步计划（建议顺序）

1. **#65**：Excel 导入按 schema 做类型转换（number/integer、boolean、数组关系、date-time），补数字/数组/日期测试，部署 8080 并从页面复验。
2. **#66、#67**：聚焦刷新只拉 `/api/state` 并缓存 catalog；写入只保存变化记录，读取建立 `Map<id, record>`。
3. **#69、#70、#71**：会话令牌哈希、名册预览按账号隔离、助手限流。安全相关优先于性能。
4. **#72、#77**：期间成本去重；助手能力边界随 #53 真实样例确认。
5. **#68、#73、#74、#75、#76**：类型检查/ESLint/CI、部署脚本入库、安全头与缓存、数据库索引与迁移、低优先级加固。
6. **#53**：拿到真实样例后逐场景验收，关闭该议题。

## 6. 总体 Roadmap 与版本计划

| 阶段 | 范围 | 状态与出口 |
| --- | --- | --- |
| A. 业务与平台基线 | 需求到项目、产品、研发执行、测试发布、交付质量、成本价值、经营治理；账号、权限、工作库、部署 | 已完成；#2 已关闭 |
| B. UI/UX 稳定性 | #55、#56–#64 | 已完成、部署、关闭 |
| C. 业务助手试点 | #53：知识检索、合同报价差异、期间成本、申报期限、经营简报、Excel 导入 | 合成样例完成；等真实样例验收 |
| D. 代码审查整改 | #65–#77，#78 跟踪 | 未开始；先修 High #65 |
| E. 内网试点与正式版本 | 独立测试库、个人账号、岗位协作、审计、备份恢复；正式版本范围与发布说明 | 未定义。`package.json` 仍为占位 0.0.0，不是产品版本；不要猜版本号或发布日期 |

版本采用提交号追踪开发内容。正式版本需在试点范围、岗位验收和运维方案确认后另行确定。

## 7. 发布与运维流程

- 服务器无法直连 GitHub。发布：本机 `git bundle create <file> main` → SFTP 上传到 `/home/opsuser/rd-main.bundle` → 执行 `/home/opsuser/deploy-8080.sh <完整40位commit>`。
- `deploy-8080.sh`：克隆 bundle 到新发布目录、复用旧 `.venv` 与 `node_modules`、修正 `server/data/schema.json` 行尾、构建、全量测试；通过后才停服、备份、切符号链接、启动并回读 `/api/session`。失败不动线上或自动回滚。
- **必须传完整 40 位提交号**；短 SHA 会在 `test "$(git rev-parse HEAD)" = "$COMMIT"` 处失败。
- 脚本会把新发布目录的 `.venv/bin` 加入测试 PATH；缺失时 Python 依赖测试失败。
- 备份：`/srv/rd-nexus/backups/<时间戳>`；发布脚本自动执行。回退时把 `current` 切回旧发布目录并启动服务。
- 8080 是构建产物，不是热更新；每次发布需重新构建，浏览器需刷新。14187 才是 Vite 热更新。
- 服务器 SSH 账号由用户掌握，密码与密钥不入库；连接方式见用户 WindTerm。需要临时工具时不要把密码写进仓库或文档。

## 8. 绝对不能重踩的坑

1. **变量遮蔽浏览器全局**：`src/App.jsx` 内已有审计变量 `history`，再用 `history.replaceState` 会报 `TypeError` 且页面无反应。浏览器 API 一律写 `window.history` / `window.location`，或重命名业务变量。启用 ESLint `no-shadow`（#68）。
2. **schema 行尾**：`server/data/schema.json` 本体校验依赖 CRLF 字节。Linux 检出为 LF 时构建和测试失败；`deploy-8080.sh` 已自动转 CRLF。不要改成本体校验更宽松而不说明。
3. **根工作树历史上不是 main**：曾长期停在 `codex/business-assistants`，在其中改代码会改到旧分支。现在已切到 main；开始工作前先 `git branch --show-current`。
4. **不要整文件覆盖 `src/App.jsx`**：多个历史工作树改过同一文件；现在已整合，但修改前先读当前版本，避免丢掉 #58/#59/#60 的错误处理、页签和焦点逻辑。
5. **测试依赖构建产物**：`tests/sites-worker.test.mjs` 读取 `dist/`；新检出直接 `npm test` 会失败，需先 `npm run build`，或按 #76 拆分测试。
6. **类型检查覆盖不全**：tsconfig 只检查 TS/TSX，`App.jsx`、`AssistantWorkspace.jsx`、`server/index.mjs` 等未检查。不要把“tsc 通过”当成全量类型安全（#68）。
7. **生产数据隔离**：自动化、导入和浏览器验收不得使用正式库；测试使用独立数据目录和账号。现有试用样例是用户明确同意后写入的生产数据，删除按业务规则。
8. **部署不能用短 SHA、不能跳过测试**：脚本先测后切；失败时不要手工跳过检查直接切符号链接。
9. **助手不能代替审批**：提案必须由有权限人员确认；状态、证据、操作人和来源按真实业务关联。
10. **不虚构成熟度**：Issue 未关闭、代码只在本地或只在测试通过，都不能写成已上线、已验收或已发布。
11. **密钥与凭据**：模型密钥只在服务端环境；不要把账号密码、DeepSeek 密钥、生产库或真实附件提交到 Git 或交接文档。
12. **CSV/Excel 导入类型**：Excel 单元格默认是字符串（#65）；不要用它导入数字或多值关系后声称成功。

## 9. 常用入口

- 前端：`src/App.jsx`、`src/PlatformPages.jsx`、`src/ManagementWorkspace.jsx`、`src/BusinessDetail.jsx`、`src/AssistantWorkspace.jsx`。
- 助手：`server/assistant.mjs`（能力定义与 `assistantReply` 分支）、`server/analysis-workspace.mjs`、`server/coremind-runtime.mjs`。
- API、权限与业务规则：`server/index.mjs`、`server/store.mjs`、`server/work-database.ts`、`server/provenance.ts`、`server/workflows.mjs`、`server/validate.mjs`。
- 测试：`tests/`（216 项）；构建：`npm run build`；类型：`npm run typecheck`；发布前：`npm test`。
- 历史工作树（只读参考，均已合并、工作区干净）：`F:\new branch\rd-nexus-ux\{integration,drafts,navigation,lifecycle}`；旧业务 Issue 工作树 `F:\new branch\rd-nexus-issues\issue-50…53`。不要从这些分支出新改动。
