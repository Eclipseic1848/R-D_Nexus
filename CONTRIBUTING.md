# 参与研枢开发

[项目首页](README.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全策略](SECURITY.md) · [查看已有议题](https://github.com/Eclipseic1848/R-D_Nexus/issues)

欢迎改正文档、报告使用问题、补充测试或提交代码。请用虚构的业务材料复现问题。涉及权限绕过、数据泄露等安全风险时，请直接使用[私密报告入口](https://github.com/Eclipseic1848/R-D_Nexus/security/advisories/new)。

## 从用户的操作开始

报告问题时，请写明岗位、入口、必要的记录状态、复现步骤、预期和实际结果。界面问题可以补充浏览器、窗口宽度和经过脱敏的截图。功能建议请说明用户现在怎样完成任务，在哪一步遇到困难。

例如，项目经理在需求池筛选“待确认”，翻到第二页，打开详情再返回。期望保留筛选和页码，实际回到了第一页。这样的描述能让其他贡献者直接复现。

## 本地开发

1. 按[快速开始](README.md#快速开始)安装 Node.js 和 Python 依赖。外部贡献者可先 Fork，再克隆自己的仓库。
2. 从最新的 `main` 创建主题分支，例如 `git switch -c fix/requirement-list-return`。在仓库根目录运行命令。
3. 用开发预览库和对应岗位复现问题。新增功能先确定用户完成任务的判据。修复缺陷时保留一个修改前会失败、修改后能通过的检查。

| 修改范围 | 从这里找代码 |
| --- | --- |
| 页面、交互与样式 | [应用入口](src/app/App.jsx) 和 `src/<功能目录>/` |
| 接口、数据与权限 | [服务入口](server/index.mjs) 和 `server/<功能目录>/` |
| 前后端契约 | [共享代码](shared/) |
| 助手任务与交互 | [助手组件](src/assistants/) · [助手服务](server/assistants/) · [扩展指南](docs/assistants/助手任务类型与扩展.md) |
| 回归测试 | [服务与组件测试](tests/) · [浏览器测试](tests/browser/) |

同一功能在前端、后端、共享代码和测试中沿用相同目录名。新增业务模块优先使用 TypeScript，中文文档和注释使用 UTF-8。业务时间采用上海时区。详见[开发与运行](docs/development/开发与运行.md)和[产品设计约定](docs/development/产品设计约定.md)。

## 验证改动

开发时先跑受影响的用例。下面的命令与[合并请求检查](.github/workflows/ci.yml)中的应用验证顺序一致。浏览器测试第一次运行前需要安装 Chromium。

```sh
npm run lint
npm test
npm run eval:agents -- --variants-only
npm run build
npm run test:sites
npx playwright install chromium
npm run test:browser
```

- 修改权限时，核对同一条记录在有权和无权岗位下的页面、接口和数据范围。
- 修改助手时，检查处理记录、正文、停止、追问和历史回看。说明使用的是受控响应还是真实模型。真实模型调用可能计费，请先确认授权。
- 修改界面时，从日常入口走完一次流程，附桌面与窄屏结果。修改文档时检查链接、命令及 GitHub 渲染。

## 提交 Pull Request

一个 PR 聚焦一个业务目标，目标分支选 `main`。说明改动前后的行为、影响的岗位、关联 Issue、已执行的检查和未验证范围。如涉及持久化数据，请说明如何迁移和恢复。

提交前用 `git diff --cached` 检查实际内容。请勿提交密钥、会话、数据库、备份、真实业务附件或包含个人信息的测试报告。保留第三方材料的来源和许可声明。
