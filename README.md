# Pinsight

本地优先（Local-First）的 AI 前端可视化自由画布与 DOM 空间图钉工作台（M0 · 支持 **Vite 5/6 + React 18/19**），覆盖「0→1 多方案探索比稿 → 移交落入 `src/` → 1→100 真实路由 DOM 图钉精修」完整闭环。

> 需求与技术文档：[docs/PRD.md](./docs/PRD.md)（v3.2） · [docs/TECH_SPEC.md](./docs/TECH_SPEC.md)（v1.1） · [docs/DSH_PLUGIN_SPEC.md](./docs/DSH_PLUGIN_SPEC.md)（v1.3）

## Monorepo 结构

- [`packages/shared`](./packages/shared) (`@pinsight/shared`)：Zod Schema、通信协议、统一可信直投模板、路径防穿越、跨进程锁与四级工作区发现
- [`packages/bridge`](./packages/bridge) (`@pinsight/bridge`)：零框架依赖页内沙盒桥（Shadow DOM 分层图钉、抗 Tailwind 语义选择器 + L2 文本重吸附、SVG 吸附、快捷键与 HMR 报错采集）
- [`packages/canvas-ui`](./packages/canvas-ui) (`@pinsight/canvas-ui`)：React 19 + Zustand + Tailwind v4 60FPS 自由画布 UI（含一键直投 DSH、多候选选择与超时重试；打包至 `packages/server/public`）
- [`packages/server`](./packages/server) (`@pinsight/server`)：双栈回环（`127.0.0.1` + `::1`）画布本地守护服务、Host/Origin/Bearer/WS 鉴权、`/ws/harness` 多连接桥接与 `POST /api/v1/dispatch` 粘性直投
- [`packages/vite`](./packages/vite) (`@pinsight/vite`)：Vite 开发态插件（虚拟预览路由、零内联脚本 Bridge 注入、`X-Frame-Options`/回环通配 CSP 解锁、Tailwind v4 `@source` 注入与 v3 提示、IPC 编译检查）
- [`packages/cli`](./packages/cli) (`pinsight`)：`stdio` MCP Server（4 个 M0 工具）、独立启动、`init-skill` 与 `stats` 验证看板
- [`packages/dsh-plugin`](./packages/dsh-plugin) (`dsh-plugin-pinsight`)：DeepSeek Harness 原生 Cordis 插件（4 个原生工具、内置 `ui-explore` Skill、一键直投桥接与 `< 15KB` `dsh web` 右侧栏内嵌画布面板）
- [`skills/ui-explore/SKILL.md`](./skills/ui-explore/SKILL.md)：多方案防同质化 Design Skill

## 快速接入（Vite + React 项目）

1. 安装开发依赖：
   ```bash
   pnpm add -D @pinsight/vite
   ```
2. 在 `vite.config.ts` 中启用插件（若使用 `@tailwindcss/vite`，建议放在 `tailwindcss()` 之前）：
   ```ts
   import { defineConfig } from 'vite';
   import react from '@vitejs/plugin-react';
   import { pinsight } from '@pinsight/vite';

   export default defineConfig({
     plugins: [react(), pinsight()],
   });
   ```
3. 启动项目 `pnpm dev`，点击终端打印的同站画布链接（`http://localhost:4310/?token=...`）。
4. **接入 DeepSeek Harness（推荐原生插件，零配置 + 一键直投 + 侧栏画布）**：
   ```bash
   npx @deepseek-ai/dsh plugin --profile web add dsh-plugin-pinsight
   ```
   详见 [`packages/dsh-plugin/README.md`](./packages/dsh-plugin/README.md)（含从旧版 MCP 平滑迁移说明）。
5. **其他 Coding Agent（Claude Code / Cursor）配置零 Token `stdio` MCP + Skill**：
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
   ```bash
   npx pinsight init-skill --target claude   # 或 --target cursor
   ```

## 开发与自动化测试

```bash
pnpm install
pnpm build        # 构建全部 7 个包（含 canvas-ui、bridge.mjs 与 dsh-plugin 服务端/客户端双产物）
pnpm typecheck    # 全仓库 TypeScript 类型检查
pnpm test         # 运行单元测试、Vite 集成测试、MCP 协议测试与多 DSH 端到端测试
pnpm test:e2e:ui  # 运行 Playwright 真实浏览器端到端 UI 自动化测试
pnpm test:all     # 运行全部测试（Vitest + Playwright）
```
