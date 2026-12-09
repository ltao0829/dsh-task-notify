# dsh-task-notify

**AI 编程代理的生命周期通知插件，当前支持 DeepSeek Harness 0.2。**

[![CI](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![npm downloads](https://img.shields.io/npm/dm/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![License: BSD-3-Clause](https://img.shields.io/badge/License-BSD--3--Clause-blue.svg)](./LICENSE)

**简体中文** · [English](./README.en.md)

当编程代理的长任务**完成**、**失败**、**后台作业结束**或**等待人工介入**（审批 / 计划评审 / 提问）时，第一时间通过页面弹窗、系统桌面通知、提示音与标题栏计数提醒你，无需一直盯着屏幕等待。

## 核心功能

- **四类生命周期触发器** —— 对话轮次完成、后台作业结束（`completed` / `failed` / `killed`）、需要人工审核（审批 / 计划评审 / 提问）以及任务失败提醒。
- **多通道提醒 + 标题栏角标** —— 交互式页面 Toast（按状态着色、SVG 图标、关闭按钮、悬停暂停倒计时）、系统桌面通知（Windows/macOS 使用浏览器通知，Linux 支持原生 `notify-send` / D-Bus 宿主后端）、Web Audio / 自定义提示音（无 / 单音 / 双音 / 三音和弦 / 自定义），以及窗口标题 `(N)` 未读角标。
- **DSH 0.2 深度适配** —— 等待 `phase === 'ready'` 后建立基线、过滤子代理会话（`origin === 'subagent'`）重复提醒、合并 `lastAgentError` 后的尾随完成事件，并结合 `mainView` 实现专注感知抑制。
- **Powertools 风格设置页面** —— 位于 **设置 → 插件 → 任务完成提醒**，提供实时运行状态与授权徽章、一键测试提醒与试听提示音、占位符快捷插入与实时弹窗预览、实时会话静音芯片以及 JSON 配置导出 / 导入 / 重置。
- **本地运行、隐私安全** —— 无外部服务器、无遥测追踪，配置仅保存于浏览器本地 `localStorage`（`dsh.taskNotify.v3`）。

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
dsh plugin --profile <web|desktop> add @ltao0829/dsh-task-notify@^0.3.0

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

桌面端也可直接在 **设置 → 插件** 中移除。如需恢复初始配置，可清理浏览器 `localStorage` 中的 `dsh.taskNotify.v3`。

</details>

## 配置说明

所有配置位于 **设置 → 插件 → 任务完成提醒**（本地存储键 `dsh.taskNotify.v3`，会自动从 `v2` 迁移）：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 总开关与触发事件 | 开启 | 启用提醒、对话完成、后台任务、监听全部会话（默认关）、需要审核、任务失败、忽略子代理会话 |
| 提醒通道与专注策略 | 始终提醒 | 浏览器系统通知、标题栏 `(N)` 未读角标、打扰时机（始终提醒 / 仅后台或失焦 / 仅窗口失焦） |
| 提示音与音量 | 无 / 100% | 无 / 单音 / 双音 / 三音和弦 / 自定义音频 URL，支持音量调节与即时试听 |
| 弹窗样式与模板 | 右下 / 5 秒 | 四个停靠角落、停留时长（3–15 秒）、自定义标题/正文模板（`{title}` / `{session}` / `{kind}`）与实时预览 |
| 免打扰与静音会话 | 关闭 / 空 | 本地时间段免打扰（支持跨零点，如 `22:00` → `08:00`）及单会话快速静音芯片 |
| 配置备份与重置 | — | 导出 / 导入 `dsh-task-notify-settings` JSON 备份文件，或一键恢复默认设置 |

页面内 Toast 在系统通知未授权或音频受限时仍作为兜底通道正常显示；所有模板输出按纯文本渲染。

## 开发与相关文档

```sh
pnpm install
pnpm run build          # 构建 lib/index.js 与 lib/client.js（运行测试前必须执行）
pnpm run typecheck
pnpm test
pnpm run coverage
pnpm run verify:profile # 在隔离临时 DSH_HOME 中验证打包、安装与 Web 启动
```

- [English README](./README.en.md) · [更新日志](./CHANGELOG.md) · [贡献指南](./CONTRIBUTING.md) · [验证报告](./docs/verification-evidence.md) · [BSD-3-Clause 协议](./LICENSE)

## 给项目点星

如果 `dsh-task-notify` 帮你省去了守着长任务盯屏的时间，欢迎在 GitHub 上为本项目点一颗 Star：[⭐ 给 `ltao0829/dsh-task-notify` 点亮 Star](https://github.com/ltao0829/dsh-task-notify)。
