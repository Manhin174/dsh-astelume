# Astelume 星光 DSH 插件 · v0.4.0

[English](README.md) · [Astelume 官网](https://astelume.cc.cd) · [在线工作台](https://astelume.cc.cd/client/) · [客户端下载](https://astelume.cc.cd/downloads/client/)

在 DSH 中连接 Astelume，为当前会话选择模型和计费分组，查看用量并按需开启付费媒体工具。推荐使用 **DSH 0.4.x** 和 **Node.js 24.9.0 及以上版本**。兼容 DSH 0.3.x、DSH Go 面板，并保留从 0.2.2-rc.1 开始的 0.2.x 基础回退。可选的 `dsh-unified-model` 支持 0.7.x 和 0.9.x。宿主提供 DSH 对等依赖，插件没有额外的第三方运行时依赖。

## 安装或升级

仅通过 **GitHub** 和 **Astelume 官网 TGZ** 分发，不发布到公共 npm。以下示例使用 `web` 配置。DSH 命令行要求将 `--profile` 放在 `add` 前，请按实际情况替换 `web`。DSH Desktop 的专用配置由桌面应用管理。

### GitHub 版本标签

```sh
dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.4.0
```

### 官网压缩包

```sh
dsh plugin --profile web add https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz
```

如需先校验再安装，请下载 [v0.4.0 压缩包](https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz)，核对 [GitHub 同版本发布页](https://github.com/Manhin174/dsh-astelume/releases/tag/v0.4.0) 上的 SHA-256。当[官网发布清单](https://astelume.cc.cd/astelume/dsh-release.json)的 `version` 为 `0.4.0` 时，也可使用清单中的哈希。在 PowerShell 中执行 `Get-FileHash -Algorithm SHA256 .\dsh-astelume-0.4.0.tgz`。确认一致后运行 `dsh plugin --profile web add (Resolve-Path -LiteralPath .\dsh-astelume-0.4.0.tgz).Path`。

只有点击 **高级设置 → 检查更新** 才会读取官网清单。插件会显示版本、SHA-256 和可复制的升级命令。检查时不发送账号凭据，也不会自动安装。未启用热重载时，安装后请重启 DSH。

## 连接账号与选择路线

1. 打开 **设置 → Astelume**，旧版宿主可从插件设置进入。点击 **连接 Astelume**，核对浏览器授权页和 DSH 中的验证码。远程宿主可复制链接和用户码。
2. 确认申请的权限。设备授权使用 PKCE 和专用凭据。实际可用范围由设备授权、当前令牌限额、获批分组及服务端策略共同决定。账号、目录、媒体和路由权限各自独立。
3. 按厂商、名称或能力筛选模型。选择“显示全部”会包含未来新增模型，勾选当前全部模型则保存固定列表。在输入框选择模型、分组、协议及可用的推理档位。会话选择只对当前会话生效。
4. 查看分组倍率和近期实测健康度。**高级设置** 支持调整分组顺序、单模型规则、倍率上限和每分钟请求数，也可核对 JSON 提案。写入路由需要 `routing:write` 权限并通过服务端版本校验。出现冲突时请先刷新并重新核对。

普通 API Key 支持对话、可用的视觉模型和本地模型白名单。可在设置中输入，或在宿主上设置仅对官网地址生效的 `ASTELUME_API_KEY`。账号用量、设备路由和媒体工具需要相应的设备授权。请勿在对话中粘贴凭据。正常断开时插件会请求撤销设备。如果撤销失败后选择仅在本地断开，请到官网核对并撤销旧设备。

## 费用与流式响应

- 账号卡展示近 24 小时、7 天或 30 天的原生用量。悬停在柱形图上可查看时间段、金额、Token 数和请求数。余额提醒默认为 1 美元，填 0 可关闭。邀请奖励资格以官网规则为准。
- 支持 OpenAI Chat、OpenAI Responses、Anthropic 和 Gemini 流式响应。DSH 0.4 为每次调用绑定凭据和路由快照。宿主可按上下文缩减输出上限，在多图预算不足时卸载较早的图片。文件附件投影为包含文件名、字节数和只读路径的句柄文本，插件不会自行读取该路径。
- Anthropic 缓存断点默认开启。较长的系统提示词、最后一项工具定义及最多两个稳定历史块合计最多四个临时断点。渠道不支持时可在高级设置中关闭。实际命中率和节省金额由上游决定。
- 带 `purpose` 的后台任务跳过主会话的默认推理档位。开启经济选组后会在获批策略内优先选择健康的低倍率分组。后台任务不会改写主会话选择。
- 每个模型和分组组合在内存中保留最近 20 次观测，最多记录 256 个组合。状态点反映成功率和首字耗时。发生 429 或服务端错误时可能提示健康备选分组。适配器的付费请求自动重试次数为 **0**。
- 原生模型控件保留团队图标并支持可延续子代理。接入 `dsh-unified-model@0.9.2` 时传递宿主的 Agent Teams 开关、推理滑块和结构化计费分组。DSH Go 的**账号与用量**面板支持切换统计区间和手动检查版本，**模型与分组**面板提供选组、健康度和辅助任务经济选组开关。

## 付费媒体与结果恢复

图片、视频、音频默认**分别关闭**。每种能力均需用户在设置中独立确认，确认绑定当前连接、配置版本和能力快照。开启图片不会改变视频或音频开关。只有对应开关已开启且所选能力仍在授权有效期内，付费工具才会注册。智能体不能自行开启任何付费开关。升级时保留 0.3 的图片偏好。

| 工具 | 用途 |
| --- | --- |
| `astelume_settings` | 读取设置，用 `read_usage` 查询 `day`、`week` 或 `month` 用量，用 `read_health` 查看健康度，刷新、保存偏好、校验或写入获准的路由 |
| `astelume_media_catalog` | 查询有效能力，可按 `image`、`video` 或 `audio` 筛选 |
| `astelume_media_get`、`astelume_media_attempt` | 以数字 `id` 查询现有任务，或以 SHA-256 `attempt_id` 追溯提交结果 |
| `astelume_image_catalog`、`astelume_image_get`、`astelume_image_attempt` | 兼容旧版的图片专用只读工具 |
| `astelume_image_generate`、`astelume_video_generate`、`astelume_audio_generate` | 在对应开关开启后，按用户明确要求提交一次任务 |

提交前先读取目录，使用精确的 `capability_id`、稳定的 `intent_id` 和目录声明的参数。视频时长、参考图、语音音色、格式和语速以具体能力为准。`bounded` 的 `max_quota` 使用原生额度单位。`native_usage` 没有独立的总额上界。结算数据缺失表示未知。目录可用不代表供应商一定能完成任务。

插件在提交前持久化本次尝试的哈希。请保留返回的 `attempt_id` 和任务 ID。异步任务用 `astelume_media_get` 查询。超时或结果未知时，仅使用 `astelume_media_attempt` 追溯，**不要重发，也不要更换意图 ID 再提交**。未找到任务不能证明未扣费。即使已关闭生成开关，只要原设备授权仍然有效，仍可查询已有任务。

图片通过 `saveImages` 保存。视频和音频优先使用宿主的 `saveFiles`，也支持 RC 版的 `saveFile`。缺少保存能力时会提供只读获取提示。下载仅接受许可的 MIME 类型，单文件上限为 32 MiB。所有工具均可独立于命令执行宿主使用。

## 本地验证 GitHub 源码

```sh
npm run build
npm run check
npm test
npm pack --ignore-scripts --dry-run
```

构建命令将 `src/client/` 组装为 `client.js`。检查命令验证语法及构建产物一致性。测试使用本地模拟数据，无需网关账号。桌面端和移动端实机渲染、线上部署及付费供应商行为需要另行验收。
