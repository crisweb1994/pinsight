# `dsh-plugin-pinsight`

[DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) 原生 Cordis 插件，用于无缝集成 **Pinsight** 本地前端可视化画布与 DOM 空间图钉工作台。

## 核心能力

1. **4 个进程内原生工具（零 `stdio` 子进程、零手动 Token）**
   - `pinsight_get_overview`：读取画布节点摘要、图钉计数与带 Token 的画布地址
   - `pinsight_get_pins`：按节点/状态拉取精简 DOM 图钉列表与沟通线程
   - `pinsight_mark_pins_fixed`：批量将已修复的 `open` 图钉流转为 `fixed`（待人类验收）
   - `pinsight_get_errors`：读取编译报错、运行时异常与非阻塞警告
   - 自动根据调用方 Session 的实时 `workingDirectory` 定位所属前端项目，禁用跨项目全局兜底。
2. **一键直投（Canvas → DSH Session）**
   - 在 Pinsight 画布点击 **「⚡ 直投 DSH」** 或 **「⚡ 直投移交」**，无需复制粘贴 Markdown，由本地 `@pinsight/server` 生成可信短指令并通过 `/ws/harness` 直接唤醒或排队投递至匹配项目的 DSH Session。
   - 严格按 `fs.realpath` 目录包含关系路由（杜绝同级项目串投），支持多 DSH 进程并行在线、409 多候选消歧与 504 超时幂等重试。
3. **`dsh web` 右侧栏内嵌画布面板（`< 15KB`，React external）**
   - 在 `dsh web` 右侧栏直接展开 Pinsight 画布、实时显示待修复图钉角标、自动完成 Vite 重启后的 Token 续期。
   - 内置 `127.0.0.1` vs `localhost` 同站引导、Schemeful Same-Site / Mixed Content 检测与非回环远程访问 Token 隔离保护。
4. **内置 `ui-explore` Design Skill**
   - 通过 DSH 原生 `ctx.skills.register` 自动注册，无需手动复制 `.dsh/skills/ui-explore/SKILL.md`。

## 快速安装

### 1. 前端项目启用 `@pinsight/vite`

```bash
pnpm add -D @pinsight/vite
```

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { pinsight } from '@pinsight/vite';

export default defineConfig({
  plugins: [react(), pinsight()],
});
```

### 2. 在 DeepSeek Harness 安装插件

```bash
# 完整体验（含 dsh web 右侧栏内嵌画布 + 一键直投 + 4 工具 + ui-explore Skill）
npx @deepseek-ai/dsh plugin --profile web add dsh-plugin-pinsight

# 若同时使用 headless / 桌面端 profile，可按需安装到对应 profile
npx @deepseek-ai/dsh plugin --profile headless add dsh-plugin-pinsight
```

启动前端项目 `pnpm dev` 与 `dsh --profile web` 后，插件会在 `< 2s` 内自动发现并连接本地画布服务，画布上的 **「⚡ 直投 DSH」** 按钮自动亮起。

## 插件配置项

可在 DSH `cordis.yml` / 插件配置面板中按需覆盖：

| 配置项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `workspace` | `string \| undefined` | `undefined` | 可选：显式指定默认前端项目根目录（默认自动按 Session `cwd` 与 `~/.pinsight/instances.json` 发现） |
| `autoRegisterSkill` | `boolean` | `true` | 是否自动注册内置 `ui-explore` Design Skill |
| `dispatchWhenBusy` | `'queue' \| 'new_session' \| 'reject'` | `'queue'` | 目标 Session 正在运行时直投策略（默认排队入 `next-turn` 队列） |
| `dispatchWhenNoSession` | `'create' \| 'reject'` | `'create'` | 无匹配 Session 时策略（仅 `web`/`desktop` 支持新建；其他模式一律拒绝以防静默错建） |
| `autoStartStandalone` | `boolean` | `false` | 仅无 Vite 场景保留配置 |

## 从旧版 `stdio` MCP 平滑迁移

若此前通过 `cordis.patch.yml` 或 MCP 列表配置了 `pinsight mcp`（例如 `mcp-pinsight` / `mcp-dsh-artifacts`）：

1. 安装 `dsh-plugin-pinsight` 后，插件启动时会自动扫描 `loader` 条目；如检测到旧 MCP 配置，会在日志中输出迁移警告。
2. 从 `cordis.patch.yml` / MCP 配置中移除旧的 `pinsight mcp` 条目即可避免重复工具名。
3. 其他不支持 Cordis 插件的 Agent（如 Claude Code、Cursor）仍继续使用 `npx -y pinsight mcp`，两者互不影响。

## 安全与常见问题

- **`127.0.0.1:3080` 与 `localhost:5173` 登录态问题**：`dsh web` 默认绑定 `127.0.0.1:3080`，而 Vite 默认使用 `localhost`。若业务页面依赖登录 Cookie，点击面板顶部同站引导条的 **「一键切换同站」**（切换至 `http://localhost:3080`），或在前端项目启动 `vite --host 127.0.0.1`。
- **远程访问保护**：若通过反代或隧道从非回环域名访问 `dsh web`，服务端接口 `/api/pinsight/state` 与浏览器端均会拦截并隐藏含 Token 的 `canvasUrl`，防止凭证外泄。
- **`dsh headless` 隔离**：`headless` 模式下插件仅注册 4 个工具与 `ui-explore` Skill，不会连接 `/ws/harness`，避免一次性任务引起画布直投按钮闪烁。
