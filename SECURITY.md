# 研枢安全策略

发现可能影响研枢用户的安全问题，请登录 GitHub，通过 **[私密报告漏洞](https://github.com/Eclipseic1848/R-D_Nexus/security/advisories/new)** 联系维护者。也可以从仓库的 **Security → Advisories → Report a vulnerability** 进入。

Please [report security vulnerabilities privately](https://github.com/Eclipseic1848/R-D_Nexus/security/advisories/new). Keep credentials, personal information and customer files out of reports. Use public issues for non-sensitive bugs and feature requests.

## 哪些问题适合私密报告

- 用户能读取超出其岗位、部门或项目范围的资料，或能执行未经授权的审批和修改。
- 附件、导出文件、搜索、知识检索、个人记忆或助手历史暴露了其他用户的数据。
- 模型配置、日志、备份或错误信息泄露了密钥或会话，或工具执行超出了已授权的范围。

请勿在公开 Issue、PR、讨论或截图中披露尚未修复的漏洞细节。普通功能问题和改进建议可按[贡献指南](CONTRIBUTING.md)提交。

## 让维护者能复核

1. 提供受影响的提交号或版本、运行环境和使用的模块。
2. 说明所需岗位、数据归属和必要的前置状态。列出预期权限与实际可见或可执行的操作。
3. 提供最小复现步骤和影响范围。可附脱敏后的错误信息、请求标识和发生时间，注明时区。

请仅在获准的环境使用虚构数据验证。不要附上真实的 API 密钥、Cookie、密码、客户原文、完整日志或数据库。若凭据已经暴露，请先联系部署方撤销或轮换相关凭据。

## 维护和修复

维护者以默认分支 [main](https://github.com/Eclipseic1848/R-D_Nexus/tree/main) 的当前代码为基线核实问题。使用自行部署的历史版本时，请一并提供对应提交和本地修改。维护者通过私密报告沟通复现情况、受影响范围、修复验证和披露安排。

部署和数据恢复请参阅[部署手册](docs/deployment/服务器部署与协同开发.md)与[备份恢复说明](docs/deployment/本机部署与恢复.md)。社区行为问题另见[行为准则](CODE_OF_CONDUCT.md)。
