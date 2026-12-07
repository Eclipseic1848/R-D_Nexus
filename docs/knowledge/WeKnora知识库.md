# WeKnora 知识库

研枢管理知识原件、发布版、阅读范围和办理记录。腾讯 WeKnora 负责解析、分块、建索引、关键词和向量检索。问策及资料助手沿用研枢现有的 CoreMind 和 DeepSeek。个人记忆和组织共享知识仍由 Hindsight 提供。

## 服务与模型

使用腾讯官方 [WeKnora v0.9.1 发行版](https://github.com/Tencent/WeKnora/releases/tag/v0.9.1) 和[同版本部署配置](https://github.com/Tencent/WeKnora/blob/v0.9.1/docker-compose.yml)。升级时重新核对官方稳定版、镜像、解析与检索接口，固定实际通过验证的标签。WeKnora 的存储与研枢工作库分别备份。

| 用途 | 模型与接口 |
| --- | --- |
| 对话生成 | 沿用研枢服务器已经配置的 DeepSeek |
| WeKnora 文档向量 | 现有内网 `Qwen3-Embedding-4B`，`http://192.168.121.33:8008/v1`，接口实测向量维度 2560 |
| WeKnora 检索重排 | 现有内网 `Qwen3-Reranker-8B`，`http://192.168.121.33:8012/v1/rerank` |
| 文档解析 | WeKnora 随发行版提供的解析服务，按样本核对 PDF 页码和 Word 正文块 |

在 WeKnora 建立研枢专用空间和知识库。创建限于该知识库的服务密钥，并授予资料写入及检索权限。通过服务端环境设置以下值。

| 环境变量 | 值 |
| --- | --- |
| `RD_NEXUS_WEKNORA_URL` | 服务器可访问的 WeKnora 地址，填写协议、主机和端口 |
| `RD_NEXUS_WEKNORA_LIBRARY_ID` | 研枢专用知识库 ID |
| `RD_NEXUS_WEKNORA_API_KEY` | 专用空间服务密钥 |
| `RD_NEXUS_WEKNORA_RERANK_MODEL_ID` | 需要重排时配置 WeKnora 内对应的重排模型 ID |

## 真实服务验收

在隔离知识库上传样本，在 120 秒内等待解析完成，限定该文档检索并核对原句。回执包含文档、片段和实际可用的原文位置。PDF 返回可靠页码时可从研枢引用跳到对应页。缺少定位时在引用中核对摘录与原件。

```bash
node --env-file=/path/to/weknora-test.env scripts/knowledge/check-weknora.mjs sample.pdf '送测前要交哪些用例材料？' '提交测试用例清单'
```

再从研枢知识库按经办人、发布人、所属部门读者和其他部门读者分别核对。新版通过审核后，当前问答采用新版。知识撤回时研枢即时停止返回它的片段，原引用仍按业务版本和当事人当前权限查看。复审或归档业务记录均随研枢工作库保留。

## 存量和恢复

对已有工作库来一次同步。首次运行可提交待解析原件，处理完成后重跑查看结果。操作前核对连接的是该环境自己的知识库。

```bash
node --env-file=/path/to/weknora.env scripts/knowledge/sync-weknora.mjs --work /path/to/work-directory
```

恢复研枢工作库和 WeKnora 后，先在隔离环境检查实际目标和最新授权。加 `--verify` 核查旧映射是否仍存在并补建丢失的索引。历史发布和撤回不进入新检索。用真实角色复查当前生效资料、撤权历史原文和撤回后的提问，再执行正式恢复。
