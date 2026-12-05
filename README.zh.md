# Astelume for DSH (`dsh-astelume`)

[English](README.md) | 中文

独立、零第三方运行依赖的 DeepSeek Harness（DSH）Host/Client 供应商插件，为 [Astelume](https://astelume.cc.cd) 提供带 PKCE 的设备授权、分级权限管理、多级模型选择器、对话看图（Vision）、图片生成工具与版本化路由偏好同步。

## 核心特性

- **分级权限 PKCE 设备授权**：使用独立 `dsh-astelume` 凭据记录与 S256 PKCE 流程；`device_code`、`code_verifier`、`nonce` 与 API 密钥仅保留在 Host，不暴露给前端；支持按需勾选权限范围。
- **分层模型选择器**：在对话输入框 `conversation.input.model`（`priority: -5`）中将 Astelume 路由折叠为 **模型 → 分组 → 协议 → 推理强度**，同时完整兼容 DeepSeek 官方及其他已安装模型提供方。
- **4 协议流式与对话看图（Vision）**：支持 `openai`、`openai-response`、`anthropic`、`gemini` 四条协议并携带 `X-Astelume-Group` 精确限定分组；包含 Gemini 工具 Schema 清洗、Anthropic `redacted_thinking` 回放保留、主流视觉模型看图与 DSH 标准错误分类（`CONTEXT_WINDOW_EXCEEDED`、`QUOTA`、`EMPTY_RESPONSE` 与密钥脱敏）。
- **短 TTL 准入缓存**：`routeFor()` 对同一凭据的 `config / routing / catalog` 读取提供 30 秒缓存与并发请求合并，减少单轮对话重复请求；写入、手动刷新、`401/403` 或凭据变更时立即失效，缓存未命中或失败仍严格 fail-closed。
- **卡片化设置页与 `.5`/`.6` 后端兼容**：余额按 `quota_per_unit` 换算显示并附原生 `SITE_QUOTA`，提供授权码一键复制、模型白名单（全选/清空）、可视化分组选择与折叠式高级诊断；在 `.5` 旧后端或未授予可选权限时平滑降级，不弹出误报红框。
- **安全生图与撤销护栏**：图片生成需同时满足服务端 `media` 权限、目录能力声明与设置页人工二次确认；提交前写入幂等预留，未知结果绝不自动重放 POST；默认优先服务端撤销设备，并提供独立确认的仅本地断开恢复入口。

---

## 环境要求

- **DSH**：`>= 0.2.2-rc.1`（提供 `@deepseek-ai/dsh-credentials` 与 `@deepseek-ai/dsh-llm`）
- **Node.js**：`>= 24.9.0`
- **Astelume 账号**：[https://astelume.cc.cd](https://astelume.cc.cd)

---

## 安装方式

### 方式一：通过 DSH 插件管理页安装（推荐）

1. 打开 DSH Web / Desktop，进入左侧边栏的 **插件（Plugins）** 管理页。
2. 选择添加外部插件包，输入 GitHub 仓库地址：
   ```text
   github:Manhin174/dsh-astelume
   ```
3. 确认安装并启用 `dsh-astelume` 组合包。若当前未启用热更新（HMR），请重启 DSH 使 Host 与 Client 生效。

### 方式二：锁定稳定版本标签安装

如需固定到已发布的 `v0.2.0` 版本，在插件安装输入框中填写：

```text
github:Manhin174/dsh-astelume#v0.2.0
```

### 方式三：本地源码开发链接（`link:`）

适用于本地修改或二次开发调试：

```bash
git clone https://github.com/Manhin174/dsh-astelume.git
cd dsh-astelume
npm run build
npm run check
npm test
```

随后在你的 DSH profile（例如 `~/.dsh/profiles/desktop/package.json` 或插件管理器本地路径）中添加：

```text
link:<你的 dsh-astelume 绝对路径>
```

修改 `src/client/*` 后需重新运行 `npm run build` 更新 `client.js`，并重启 DSH（未启用 HMR 时）。

---

## 使用教程

### 1. 连接 Astelume（设备授权与权限范围）

1. 打开 DSH **插件配置 → Astelume 星光（`dsh-astelume`）**。
2. 在「连接与设备权限」卡片中勾选需要的权限范围（Scope）：

| 权限 Scope | 用途说明 |
|---|---|
| `inference` | 文本与视觉模型流式推理 |
| `account:read` | 读取账户名称、分组、原生余额与设备用量 |
| `catalog:read` | 读取已授权模型目录与读写版本化偏好设置 |
| `media` | 查询已授权图片能力、提交生图/修图任务并恢复历史任务 |
| `routing:write` | 在设备审批边界内修改当前专属 Key 的路由策略（仅 `.6` 后端） |

3. 点击 **使用设备授权连接**，页面会显示一次性 `user_code`。
4. 点击 **复制授权码** 与 **打开授权页面**，在浏览器中登录 Astelume 并核对授权码、分组与倍率上限后确认批准。
5. DSH 会自动轮询完成凭据绑定，成功后状态切换为 **已连接**。

### 2. 查看账户余额与用量

连接后可在「账户」卡片查看：
- **账户名与所属分组**
- **余额与设备用量**：若服务端返回 `quota_per_unit`，界面会换算显示美元估值并在下方保留原始 `SITE_QUOTA` 整数；未知额度不会伪造为 `0`。
- **快捷入口**：**打开充值页面**、**打开邀请计划**（5% 邀请站内奖励不等于价格优惠 5%）。

### 3. 使用分层模型选择器与白名单

- **对话模型选择器**：点击聊天输入框底部的模型选择器，选择 `Astelume` 分组，按 **模型 → 分组 →（多协议时）协议** 逐级选择；若模型支持推理强度（如 `low` / `medium` / `high`），可在菜单顶部切换 **推理强度**。
- **模型白名单与默认偏好**：在设置页「模型与偏好」卡片中，勾选 **选择明确的模型白名单** 可用关键词筛选、**全选 / 清空** 模型；还可配置首选默认模型/分组/协议与推理强度，点击 **保存偏好** 同步至服务端（采用 CAS 版本号防并发覆盖）。

### 4. 对话看图（Vision 输入）

- 当服务端目录声明了 `input_modalities` 时严格遵循服务端声明；未声明时自动为常见多模态模型族（如 `claude-3/4`、`gpt-4o/4.1/5/o1/o3/o4`、`gemini-1.5/2/2.5/3`、`qwen-vl`、`glm-4v` 等）启用 `text + image`。
- 在多模态模型对话中直接粘贴或上传图片即可；若当前模型为纯文本模型，插件会在发起远端请求前拦截并返回 `INPUT_MODALITY_UNVERIFIED`，避免无效请求。

### 5. 开启与使用图片生成 / 编辑

图片生成默认关闭，需满足三重门控后方可使用：
1. 授权时已授予 `media` 与 `catalog:read` 权限，且当前目录存在有效的图片能力；
2. 用户先保存或放弃未保存的偏好草稿；
3. 在「图片生成与编辑」卡片中点击 **启用图片生成**，核对弹出提示后点击 **确认图片能力与计费偏好**（Agent 工具无法自行开启计费开关）。

开启后可在对话中直接让 Agent 生成或编辑图片（支持 DSH 附件引用与蒙版，视模型能力而定）。

### 6. 路由策略配置与 `.5` / `.6` 后端差异

- **`.6` 分级权限后端**：授予 `routing:write` 后，可在设置页「路由策略」卡片点击 **载入当前路由**，选择 `fixed`（固定分组）、`auto`（有序故障转移）或 `custom`（逐模型自定义 JSON），点击标签快速切换分组并保存。
- **`.5` 传统后端**：自动识别并切换为 `传统后端 (.5)` 模式，保留文本推理、账户、目录与偏好读写，隐藏不可用的 `media` / `routing:write` 报错，仅保留「路由建议 JSON」离线校验器。

---

## 内置 Agent 工具速查

| 工具名称 | 功能说明 | 并发安全 |
|---|---|---|
| `astelume_settings` | 读取状态/刷新、保存偏好、校验或保存受限路由（不可批准授权或开启图片计费） | `read` / `refresh` / `propose_routing` 只读安全 |
| `astelume_image_catalog` | 查询当前设备已授权的图片模型、尺寸、质量、数量与参考图上限（不产生费用） | 是 |
| `astelume_image_generate` | 提交一次用户请求的图片生成或编辑，写入幂等预留；未知结果绝不重放 POST | 否 |
| `astelume_image_get` | 按任务 `id` 只读查询图片状态并下载保存为 DSH 附件 | 是 |
| `astelume_image_attempt` | 按 `attempt_id`（SHA-256）只读核对或恢复已提交但结果未知的任务 | 是 |

---

## 常见问题与排错（FAQ）

| 错误代码 | 常见原因与处理建议 |
|---|---|
| `VERSION_CONFLICT` | 配置或路由已在其他页面被修改。请刷新状态、核对草稿后重新保存。 |
| `DSH_SCOPE_REQUIRED` | 当前设备缺少对应 Scope（如 `media` 或 `routing:write`）。断开后重新授权并勾选对应权限。 |
| `CATALOG_SCOPE_REQUIRED` | 修改模型或图片偏好需要 `catalog:read` 权限；仅有 `media` 时仍可用只读工具恢复已有图片任务。 |
| `ROUTING_EXCEEDS_AUTHORIZATION` | 路由策略超出了设备授权时锁定的模型、分组或倍率上限。 |
| `DEVICE_EXPIRED` / `AUTH_REQUIRED` | 设备授权已过期或在网站端被撤销。优先尝试 **撤销此设备**；若服务端已失效无法确认撤销，可使用下方的 **仅断开本地连接以重新绑定…**，确认知悉服务端状态未知后在本地解绑并重新授权。 |
| `IMAGE_UNKNOWN_ATTEMPT_FROZEN` | 存在结果未知的图片任务。请先用 `astelume_image_attempt` 核对服务端记录，不要重复生图。 |

> **关于「服务端撤销」与「仅本地断开」**：插件默认先请求服务端撤销设备，只有收到明确确认后才删除本地凭据。若网络异常或旧设备已在网站失效，本地凭据会保留以便重试；如需强制解绑重连，请使用 **仅断开本地连接以重新绑定…** 并手动前往 Astelume 网站核对旧设备状态。

---

## 二次开发与校验

```bash
npm run build                        # 从 src/client/* 拼装生成 client.js
npm run check                        # 语法检查全部 33 个 JS/MJS 文件并校验 client.js 无漂移
npm test                             # 运行 Node 内置测试套件
npm pack --ignore-scripts --dry-run  # 预览发布包文件清单
```

### 验证边界

本仓库不包含安装脚本、部署脚本或自动发起付费请求的代码，且不读取或修改 `dsh-neartoken`。离线单元测试与打包校验不能替代真实 DSH Desktop 界面渲染与已认证服务端端到端实测。
