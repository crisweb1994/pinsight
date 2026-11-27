# `@pinsight/server`

**Pinsight** 本地优先画布守护服务（Local-First Canvas Daemon），内嵌自由画布前端静态资源，提供图钉三态持久化、实时 WebSocket 同步、多 Harness 桥接与一键直投路由。

- 源码仓库：[https://github.com/crisweb1994/pinsight](https://github.com/crisweb1994/pinsight)
- 大多数前端项目只需安装 [`@pinsight/vite`](https://www.npmjs.com/package/@pinsight/vite)，无需直接手动运行本包。

## 核心职责

- **双栈回环监听与安全防线**：仅绑定 `127.0.0.1` 与 `::1`，强制校验 `Host` 白名单、`Origin`、`Bearer Token`（`timingSafeEqual`）及同站重定向。
- **单写者原子持久化**：维护工作区 `.pinsight/canvas.json`、`pins.json`、`errors.json`、`.events.jsonl` 与全局 `~/.pinsight/instances.json`。
- **实时文件监听**：监听 `.pinsight/<topic>/<variant>/meta.json` 与源码变更，自动平铺挂载新探索方案。
- **双通道 WebSocket 分流**：
  - `/ws`：服务画布前端（`state:init`、`pin:updated`、`node:upserted`、`harness:status`、`harness:dispatch-result`）。
  - `/ws/harness`：仅允许无 `Origin` + `Bearer Token` 的本地 Harness 插件（如 [`dsh-plugin-pinsight`](https://www.npmjs.com/package/dsh-plugin-pinsight)）多连接接入，支持 `4009`（Superseded）防互踢机制。
- **一键直投网关（`POST /api/v1/dispatch`）**：严格校验画布 `Origin`、按 ID 生成可信短指令（不透传任意 `prompt`）、5 分钟 `requestId` 粘性去重缓存、多候选 `409` 消歧与 `504` 超时迟到回执广播。

## 编程接口

```ts
import { startCanvasServer } from '@pinsight/server';

const handle = await startCanvasServer({
  workspaceRoot: process.cwd(),
  viteOrigin: 'http://localhost:5173',
  port: 4310,
});

console.log('Pinsight Canvas:', handle.canvasUrl);
```

## License

MIT
