# `@pinsight/vite`

Vite 5/6 开发态插件，为前端 React 项目零侵入接入 **Pinsight** 本地可视化自由画布与 DOM 空间图钉工作台。

- 源码仓库：[https://github.com/crisweb1994/pinsight](https://github.com/crisweb1994/pinsight)
- 仅在开发态生效（`apply: 'serve'`），`vite build` 生产构建 **零污染、零注入**。

## 核心能力

- **自动拉起/复用本地画布守护服务**：Vite 启动监听后自动启动 `@pinsight/server`（默认 `:4310`）并在终端打印同站画布链接。
- **探索方案虚拟预览路由**：自动挂载 `/__pinsight/<topic>/<variant>` 虚拟页面，包装项目的 `.pinsight/preview.tsx` 复用真实样式与组件库 Provider。
- **页内沙盒桥注入**：零内联脚本注入 `@pinsight/bridge`，支持 DOM 节点打图钉、Shadow DOM 分层渲染、快捷键（`C` 打点 / `Shift+Esc` 退出）及页面运行时报错回传。
- **开发态 iframe 头部解锁**：自动移除 `X-Frame-Options`，并在 `Content-Security-Policy` 的 `frame-ancestors` 中放行画布与本机回环端口通配（支持嵌入 `dsh web` 侧栏）。
- **Tailwind CSS 友好**：自动为 Tailwind v4 注入 `@source "../.pinsight"`；检测到 Tailwind v3 遗漏 `.pinsight` 扫描路径时主动提示。
- **编译报错 IPC 自检**：配合 Agent 的 `pinsight_get_errors` 工具进行模块依赖图级编译检查。

## 安装与配置

```bash
pnpm add -D @pinsight/vite
```

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { pinsight } from '@pinsight/vite';

export default defineConfig({
  // 若项目使用 Tailwind v4 (@tailwindcss/vite)，建议放在 tailwindcss() 之前
  plugins: [react(), pinsight()],
});
```

### 可选配置项（`PinsightPluginOptions`）

```ts
pinsight({
  port: 4310, // 画布服务起始端口（冲突时自动顺延）
  frameAncestors: ['http://127.0.0.1:3080'], // 额外允许嵌套的父源（默认已放行本机回环通配）
});
```

## 配合 Coding Agent 使用

- **DeepSeek Harness（推荐）**：`npx @deepseek-ai/dsh plugin --profile web add dsh-plugin-pinsight`
- **Claude Code / Cursor**：配置 `npx -y pinsight mcp`（详见 [`pinsight`](https://www.npmjs.com/package/pinsight)）

## License

MIT
