# Astelume for DSH (`dsh-astelume`)

[English](README.md) | 中文

独立、零第三方运行依赖的 DeepSeek Harness（DSH）Host/Client 供应商插件，为 [Astelume](https://astelume.cc.cd) 提供 **DSH `0.3.x` 与 `0.2.x` 双版本兼容**、一键带码 PKCE 设备授权（附备用 API Key / 环境变量 `ASTELUME_API_KEY`）、无侵入模型分组菜单、可选 `dsh-unified-model` 集成、DSH Go 原生面板、日/周/月消耗概览、对话看图（Vision）与图片生成工具。

## 核心特性

- **一键连接 + 备用 API Key**：在 **设置 → Astelume**（DSH 0.3 一级侧边栏）或插件设置（DSH 0.2）点击 **连接 Astelume**，自动申请常用权限并唤起系统默认浏览器直达预填好授权码的页面（远程/无桌面环境自动降级为可复制链接与确认码）。也支持在折叠入口粘贴普通 API Key，或在 Host 环境变量设置 `ASTELUME_API_KEY`（仅限官方默认站点）。
- **DSH 0.3 与 0.2 双版本运行时兼容**：
  - **Host WebServer 鉴权**：自动探测 DSH 0.3 原生 `auth: 'required'`（`server.authorize` / `authPolicy`），在 DSH 0.2 回退至 `connection.requestRejection` + Origin 校验，两者均缺失时严格 fail-closed 返回 `503 HOST_AUTH_UNAVAILABLE`。
  - **设置页与三路模型选择器**：DSH 0.3 注册一级侧边栏 `settings.section` 并保留 0.2 `plugins.bundle.config`；对话模型菜单按「检测到 `dsh-unified-model` → DSH 0.3 原生 `conversation.input.model.options`/`.pane` 无侵入扩展 → DSH 0.2 独立分层选择器」三路自适应，不抢占其他插件菜单项。
- **极简 3 卡设置页 + 日/周/月用量**：
  1. **账号与连接**：余额（按 `quota_per_unit` 换算并附原生 `SITE_QUOTA`）、充值/邀请快捷入口、安全撤销断开，以及 **日 / 周 / 月** 消费金额、Token、请求数与模型占比条。
  2. **模型白名单**：关键词筛选 + 勾选即自动保存并立即生效（`replace()` 实时刷新目录）。
  3. **图片生成**：单开关（需人工触发）+ 可用生图模型/分组复选，Agent 工具无法自行开启计费。
  4. **高级设置（默认折叠）**：自定义 HTTPS/回环端点（已连接时锁定，防凭据跨站点泄露）、设备路由策略、目录诊断表与仅本地断开恢复入口。
- **4 协议流式、看图与会话亲和**：支持 `openai`、`openai-response`、`anthropic`、`gemini`，按 `X-Astelume-Group` 精确路由；透传 `sessionId` 会话亲和键保 Prompt Cache；新增 64 字符确定性 `wireCallId` 规范化、Gemini Schema 清洗、Anthropic `redacted_thinking` 回放与多模态看图。
- **DSH Go 原生面板**：在搭载 `dshGo` 的宿主上自动挂载「账号与用量」与「模型与分组」两个原生面板，非 DSH Go 环境零副作用。

---

## 环境要求

- **DSH**：`>= 0.2.2-rc.1`（推荐 `0.3.0-rc` 及以上）
- **Node.js**：`>= 24.9.0`
- **Astelume 账号**：[https://astelume.cc.cd](https://astelume.cc.cd)

---

## 安装方式

### 方式一：从 GitHub 安装（推荐）

在 DSH **插件管理** 中输入 `github:Manhin174/dsh-astelume#v0.3.0`。此版本暂未发布到 npm，不能只填包名。

也可以按 DSH 版本选择一条命令：

```bash
# DSH 0.3
dsh plugin add github:Manhin174/dsh-astelume#v0.3.0
# DSH 0.2（web 配置）
dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.3.0
```

### 方式二：安装本地 TGZ 包

从 [Astelume 官网](https://astelume.cc.cd/astelume/dsh-astelume-0.3.0.tgz) 或 [GitHub Releases](https://github.com/Manhin174/dsh-astelume/releases/tag/v0.3.0) 下载 `dsh-astelume-0.3.0.tgz`，核对发布页的 SHA-256 后，在下载目录执行：

```bash
dsh plugin --profile web add ./dsh-astelume-0.3.0.tgz
```

---

## 3 步快速开始

1. 安装 `dsh-astelume`（未开启 HMR 时重启 DSH）。
2. 打开 **设置 → Astelume**（DSH 0.3）或 **插件 → Astelume**（DSH 0.2），点击 **连接 Astelume**。
3. 在自动弹出的浏览器页面核对确认码并批准连接（需完成一次站点账号验证），DSH 会自动连上并载入全部可用分组。

> **关于备用 API Key / `ASTELUME_API_KEY`**：展开「改用 API 密钥连接」粘贴普通 `sk-...` 密钥，或在 Host 环境变量中设置 `ASTELUME_API_KEY`（仅作用于默认官方站点）。普通密钥支持对话、看图与本地白名单；余额、日/周/月消耗统计、生图与设备路由策略仅对设备授权密钥开放。

---

## 二次开发与校验

```bash
npm run build                        # 从 src/client/* 拼装生成 client.js
npm run check                        # 校验全部 JS/MJS 语法并确认 client.js 零漂移
npm test                             # 运行 Node 内置测试套件
npm pack --ignore-scripts --dry-run  # 预览 npm 发布包文件清单
```

### 验证边界

本仓库不包含自动部署或付费请求脚本，不读取或修改 `dsh-neartoken`。离线单元测试覆盖 Host、Client、DSH 0.2/0.3 双宿主模拟与 DSH Go view-v2 面板契约；真实桌面端渲染与线上流式需在对应 DSH 宿主中实测。
