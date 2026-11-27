# Pinsight

[![npm @pinsight/vite](https://img.shields.io/npm/v/@pinsight/vite?label=%40pinsight%2Fvite&color=4f46e5)](https://www.npmjs.com/package/@pinsight/vite)
[![npm dsh-plugin-pinsight](https://img.shields.io/npm/v/dsh-plugin-pinsight?label=dsh-plugin-pinsight&color=0ea5e9)](https://www.npmjs.com/package/dsh-plugin-pinsight)
[![npm pinsight](https://img.shields.io/npm/v/pinsight?label=pinsight%20CLI%2FMCP&color=10b981)](https://www.npmjs.com/package/pinsight)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](./LICENSE)

**本地优先（Local-First）的 AI 前端可视化自由画布与 DOM 空间图钉工作台**（支持 Vite 5/6 + React 18/19）。

让开发者与 Coding Agent（DeepSeek Harness / Claude Code / Cursor）围绕**真实可交互页面**协作：从 **0→1 多方案可视化比稿**、**一键移交落入 `src/`**，到 **1→100 真实路由 DOM 打图钉精修与验收闭环**，不再反复截图、口头描述 DOM 位置或复制粘贴。

---

## 它解决什么问题？

用 AI 写前端页面时，常见 3 个低效痛点：
1. **盲改单方案**：Agent 一次只能改当前页面，想对比 2–3 种布局/交互方案很麻烦。
2. **反馈成本高**：看到某颗按钮、间距或弹窗不对，要截图 + 描述“页面右上角第二个蓝按钮偏下 4px”，Agent 还经常改错元素。
3. **缺少验收闭环**：改完后哪些修好了、哪些需要打回，全靠人肉翻聊天记录。

**Pinsight 的做法：**
- **多方案自由画布（0→1 探索）**：配合内置 `ui-explore` Skill，Agent 在 `.pinsight/<topic>/v1..v3/` 写入多套复用项目真实组件库与 Design Tokens 的探索方案，画布自动平铺挂载、同屏交互比稿。
- **真实路由 DOM 空间图钉（1→100 精修）**：按 `C` 键直接在页面任意 DOM 元素上插图钉留言，自动采集语义 CSS Selector、精简 HTML 切片、视口尺寸与完整沟通线程；支持 **open（红）→ fixed（黄，待验收）→ resolved（绿，已关闭）/ 打回重开** 三态验收流。
- **原生直投 DeepSeek Harness**：安装 `dsh-plugin-pinsight` 后，可在 `dsh web` 右侧栏直接展开画布，点击 **「⚡ 直投 DSH」** 或 **「⚡ 直投移交」**，零复制粘贴把任务直接送入当前项目的 DSH 会话，并实时同步待修复角标与编译/运行时报错。

```mermaid
flowchart LR
    A["1. Agent 生成多方案<br/>.pinsight/topic/v1..v3"] --> B["2. Pinsight 自由画布<br/>同屏交互比稿 / DOM 打图钉"]
    B -- "⚡ 一键直投 DSH<br/>(或复制 Markdown / MCP 拉取)" --> C["3. Coding Agent<br/>pinsight_get_pins → 改码<br/>pinsight_get_errors → 自检"]
    C -- "pinsight_mark_pins_fixed" --> D["4. 图钉变黄待验收<br/>HMR 实时生效 → 验收关闭 / 打回"]
    B -- "⚡ 移交落入 src/" --> E["5. 注册真实路由<br/>替换 mock → 挂载 URL 节点继续 1→100 精修"]
```

---

## 核心特性一览

| 能力 | 说明 |
| :--- | :--- |
| **零生产污染 Vite 插件** | `@pinsight/vite` 仅在 `vite serve` 生效（`apply: 'serve'`），`vite build` 零代码注入 |
| **保留业务登录态** | 同站加载宿主 Vite 路由 + 自动放行开发态 `X-Frame-Options` / `CSP frame-ancestors`，真实业务页 Cookie 完整保留 |
| **双端零配置接入** | **DeepSeek Harness** 原生 Cordis 插件（4 原生工具 + 内置 Skill + 侧栏画布 + 一键直投）；**Claude Code / Cursor** 支持零 Token `stdio` MCP |
| **编译 + 运行时报错自检** | Agent 调用 `pinsight_get_errors` 即可读取最新 Vite 编译错、页面异常与 `console.error`（带 `stale` 新鲜度标记） |
| **本地安全优先** | 仅绑定本机回环（`127.0.0.1` + `::1`），严格校验 `Host` / `Origin` / `Bearer Token`；远程访问 `dsh web` 自动隐藏画布 Token |

---

## 30 秒快速接入

### 1. 在你的 Vite + React 项目启用 `@pinsight/vite`

```bash
pnpm add -D @pinsight/vite
```

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { pinsight } from '@pinsight/vite';

export default defineConfig({
  // 若使用 Tailwind v4 (@tailwindcss/vite)，建议将 pinsight() 放在 tailwindcss() 之前
  plugins: [react(), pinsight()],
});
```

启动开发服务 `pnpm dev`，终端会打印本地画布地址（如 `http://localhost:4310/?token=...`）。

### 2. 接入你的 Coding Agent

#### 方式 A：DeepSeek Harness（推荐 · 原生插件 + 一键直投 + 右侧栏画布）

```bash
npx @deepseek-ai/dsh plugin --profile web add dsh-plugin-pinsight
```

安装后自动获得 4 个原生工具、`ui-explore` Design Skill、画布 **「⚡ 直投 DSH」** 与 `dsh web` 右侧栏画布面板（详见 [`packages/dsh-plugin/README.md`](./packages/dsh-plugin/README.md)）。

#### 方式 B：Claude Code / Cursor（零 Token `stdio` MCP）

在 Agent 的 MCP 配置中加入：

```json
{
  "mcpServers": {
    "pinsight": {
      "command": "npx",
      "args": ["-y", "pinsight", "mcp"],
      "toolLoading": "on-demand"
    }
  }
}
```

按需安装 `ui-explore` Design Skill：

```bash
npx pinsight init-skill --target claude   # 或 --target cursor / --target dsh
```

---

## 发布包与 Monorepo 结构

| 包名 | 目录 | 职责 |
| :--- | :--- | :--- |
| **`@pinsight/vite`** | [`packages/vite`](./packages/vite) | Vite 开发态插件（虚拟预览路由、Bridge 注入、CSP/XFO 解锁、Tailwind v4 `@source` 注入、IPC 编译检查） |
| **`@pinsight/server`** | [`packages/server`](./packages/server) | 双栈回环画布守护服务、鉴权、`/ws/harness` 多连接桥接、`POST /api/v1/dispatch` 粘性直投、原子持久化 |
| **`pinsight`** | [`packages/cli`](./packages/cli) | CLI 工具：`pinsight mcp`（4 个 `stdio` MCP 工具）、`init-skill`、`stats` 指标看板 |
| **`dsh-plugin-pinsight`** | [`packages/dsh-plugin`](./packages/dsh-plugin) | DeepSeek Harness 原生 Cordis 插件（4 原生工具、Skill、直投桥接与 `< 15KB` `dsh web` 右侧栏面板） |
| `@pinsight/canvas-ui` | [`packages/canvas-ui`](./packages/canvas-ui) | React 19 + Zustand + Tailwind v4 60FPS 自由画布 UI（内嵌打包至 `@pinsight/server/public`） |
| `@pinsight/bridge` | [`packages/bridge`](./packages/bridge) | 零框架依赖页内沙盒桥（Shadow DOM 分层图钉、语义选择器 + L2 文本重吸附、HMR 报错采集） |
| `@pinsight/shared` | [`packages/shared`](./packages/shared) | 共享 Zod Schema、通信协议、统一可信直投模板、路径防穿越与四级工作区发现 |

---

## 本地开发与测试

```bash
pnpm install
pnpm build        # 构建全部 7 个包（含 canvas-ui、bridge.mjs 与 dsh-plugin 双端产物）
pnpm typecheck    # 全仓库 TypeScript 类型检查
pnpm test         # 运行单元测试、Vite 集成测试、MCP 协议测试与多 DSH 端到端测试
pnpm test:e2e:ui  # 运行 Playwright 真实浏览器端到端 UI 自动化测试
pnpm test:all     # 运行全部测试（Vitest + Playwright）
```

## License

[MIT](./LICENSE)
