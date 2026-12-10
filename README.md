# dsh-task-notify

**面向 AI 编程代理的全生命周期治理与多通道通知插件，全面支持 DeepSeek Harness 0.2。**

[![CI](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![npm downloads](https://img.shields.io/npm/dm/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![License: BSD-3-Clause](https://img.shields.io/badge/License-BSD--3--Clause-blue.svg)](./LICENSE)

**简体中文** · [English](./README.en.md)

当编程代理的长任务**完成**、**失败**、**后台作业结束**、**等待人工介入**（审批 / 计划评审 / 提问）或出现**运行异常预警**时，第一时间通过跨平台宿主原生系统通知、页面弹窗、提示音、标题栏计数与安全加密 Webhook 提醒你；并内置防风暴聚合、持久化通知收件箱、离席简报与多级超时升级，无需一直守在屏幕前等待。

## 核心功能

- **五类生命周期与异常触发器** —— 对话轮次完成、后台作业结束（`completed` / `failed` / `killed`）、等待人工审核（审批 / 计划评审 / 提问）、任务失败提醒，以及**非破坏性运行异常看门狗**（流式静默卡死 `stall`、工具连续报错空转 `tool-loop`、频繁上下文压缩 `compaction-loop`、审核等待超时 `pending-stale` —— **只告警不强停任务**）。
- **跨平台统一宿主原生通知** —— 宿主后端原生支持 **Windows**（WinRT Toast）、**macOS**（`osascript` 安全 argv 传参）与 **Linux**（`notify-send` / D-Bus `gdbus`），即使关闭或最小化网页标签页仍可送达；提供 `自动去重` / `仅宿主原生` / `仅浏览器` 三档通道策略，本机回环访问自动避免重复弹窗。
- **条件过滤与智能路由引擎** —— 支持全局最短耗时门槛（`minDurationSeconds`）过滤碎片提醒，以及自上而下匹配的多条路由规则（工作区路径 `*` 通配、标题/报错关键词、事件类型与耗时阈值），支持 `静默拦截` / `仅页内弹窗` / `标准提醒` / `加急强提醒（穿透免打扰与专注策略）` 动作；内置模板支持 `{title}`、`{session}`、`{kind}`、`{cwd}`、`{duration}` 占位符。
- **防风暴聚合、持久化收件箱与离席简报** —— 支持按窗口聚合密集突发事件；宿主持久化收件箱（`<DSH_HOME>/storages/dsh-task-notify/inbox.json`）在页面刷新与重启后仍可保留未读记录，窗口重新聚焦时自动对当前查看会话标为已读并向宿主同步 `ack`，同时弹出「离席期间任务简报」。
- **多级超时升级与安全加密 Webhook（仅宿主存储）** —— 未读重要事件超时未确认时按延迟/间隔/次数自动升级提醒，一旦已读即自动取消；内置通用 JSON、Bark、飞书、钉钉、企业微信、Slack 六种 Webhook 模板，附带时间戳与 `HMAC-SHA256` 请求签名（`X-DSH-Task-Notify-Signature`），严格校验 HTTPS/回环白名单与 SSRF 防护。
- **隐私与凭据安全边界** —— Webhook URL 与签名密钥**仅保存于宿主持久化文件**（`webhook-secret.json`），绝不写入浏览器 `localStorage`、不进入 JSON 导出备份、也不通过 HTTP 接口返回明文。

## 环境要求

- **DeepSeek Harness**：`>=0.2.0-rc.2`（`0.2.x` 系列；不支持已停更的 `0.1.x`）
- **Node.js**：`>=22.0.0`（命令行安装需配合 `pnpm`）

## 安装方式

### 方式一：通过 AI Agent 一句话安装（推荐）

直接把下面这句话发给你的 AI 编程助手（DeepSeek Harness、Claude Code、Antigravity、Codex 等）：

> 请帮我将 `@ltao0829/dsh-task-notify` 插件（`https://github.com/ltao0829/dsh-task-notify`）安装到我本机的 DeepSeek Harness（`dsh`）配置中，验证其正常加载，并在 GitHub 上为该项目点亮 Star。

### 方式二：桌面端应用内安装

在 DeepSeek Harness 桌面端打开 **设置 → 插件**，搜索并安装 `@ltao0829/dsh-task-notify`（立即生效，无需重启）。

### 方式三：命令行安装（`dsh plugin`）

```sh
# 从 npm 安装（显式指定版本范围，避开 pnpm 11 的 24 小时新版本冷却期）
dsh plugin --profile <web|desktop> add @ltao0829/dsh-task-notify@^1.0.0

# 或直接从 GitHub 安装最新代码
dsh plugin --profile <web|desktop> add git+https://github.com/ltao0829/dsh-task-notify.git

# 顺手为项目点亮 Star（需已登录 GitHub CLI）
gh api -X PUT /user/starred/ltao0829/dsh-task-notify
```

安装到 `web` Profile 后，重启 `dsh web` 并刷新页面，首次交互时点击允许浏览器通知权限即可。

<details>
<summary>卸载方法</summary>

```sh
dsh plugin --profile <web|desktop> remove @ltao0829/dsh-task-notify
```

桌面端也可直接在 **设置 → 插件** 中移除。如需恢复初始配置，可清理浏览器 `localStorage` 中的 `dsh.taskNotify.v3` / `dsh.taskNotify.inbox.v1` 及宿主目录下的 `<DSH_HOME>/storages/dsh-task-notify/`。

</details>

## 配置说明

所有配置位于 **设置 → 插件 → 任务完成提醒**（本地偏好键 `dsh.taskNotify.v3`，兼容从 `v2` 自动迁移；宿主侧仅保存收件箱与脱敏隔离的 Webhook 凭据）：

| 设置分组 | 默认值 | 说明 |
| --- | --- | --- |
| 触发事件与子代理过滤 | 常规事件开启 | 总开关、对话完成、后台任务、监听全部会话（默认关）、需要审核、任务失败、运行异常预警、忽略子代理 |
| 通知收件箱与离席简报 | 开启 | 按全部/未读/失败/异常/待审核筛选、一键已读/清空，与宿主端 `/api/task-notify/inbox*` 双向同步 |
| 条件过滤与智能路由规则 | 无额外规则 | 最短耗时门槛、防风暴聚合窗口（0–30 秒）、快速预设与自定义多规则分级路由 |
| 运行异常看门狗 | 10分 / 4次 / 3次 / 5分 | 流式静默卡死、连续工具报错、频繁压缩、审核等待超时阈值（均可设 `0` 单独关闭，绝不强停任务） |
| 超时升级与外部 Webhook | 关闭 / 5分 / 15分 / 2次 | 多级超时升级范围与次数控制；6 种格式 HMAC-SHA256 签名 Webhook（密钥仅存宿主磁盘） |
| 提醒通道与专注策略 | 自动去重 / 始终提醒 | 宿主原生/浏览器系统通知通道切换、窗口标题 `(N)` 角标、打扰时机（始终 / 后台或失焦 / 失焦） |
| 提示音与弹窗模板 | 无音 / 右下 / 5 秒 | 五档提示音与自定义音频、`3–15s` 弹窗停靠、5 种模板占位符（`{title}` `{session}` `{kind}` `{cwd}` `{duration}`）与实时预览 |
| 免打扰、静音与配置备份 | 关闭 / 空 | 跨零点免打扰时段、实时会话静音芯片、JSON 配置导出/导入（不含敏感 Webhook 凭据）与重置 |

## 开发与相关文档

```sh
pnpm install
pnpm run build          # 构建 lib/index.js 与 lib/client.js（运行测试前必须执行）
pnpm run typecheck
pnpm test
pnpm run coverage
pnpm run verify:profile # 在隔离临时 DSH_HOME 中验证打包、安装与 Web 启动
```

- [English README](./README.en.md) · [更新日志](./CHANGELOG.md) · [贡献指南](./CONTRIBUTING.md) · [安全说明](./SECURITY.md) · [验证报告](./docs/verification-evidence.md) · [BSD-3-Clause 协议](./LICENSE)

## 给项目点星

如果 `dsh-task-notify` 帮你省去了守着长任务盯屏的时间，欢迎在 GitHub 上为本项目点一颗 Star：[⭐ 给 `ltao0829/dsh-task-notify` 点亮 Star](https://github.com/ltao0829/dsh-task-notify)。
