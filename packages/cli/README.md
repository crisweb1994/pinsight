# `pinsight`

**Pinsight** 官方命令行工具与零 Token `stdio` MCP Server，帮助 Coding Agent（Claude Code、Cursor、DeepSeek Harness 等）直接读取本地画布节点、DOM 空间图钉、编译/运行时报错并流转修复状态。

- 源码仓库：[https://github.com/crisweb1994/pinsight](https://github.com/crisweb1994/pinsight)
- 若使用 **DeepSeek Harness (`dsh`)**，推荐直接安装原生插件 [`dsh-plugin-pinsight`](https://www.npmjs.com/package/dsh-plugin-pinsight) 获得一键直投与侧栏内嵌画布体验。

## 提供的 4 个 MCP 工具

| 工具名 | 作用 |
| :--- | :--- |
| `pinsight_get_overview` | 返回画布节点摘要（ID、源码路径 / URL、图钉计数）、画布在线态与带 Token 的画布链接 |
| `pinsight_get_pins` | 拉取指定节点或全局 DOM 图钉（含语义 CSS Selector、精简 HTML 切片、页面 URL 与沟通线程） |
| `pinsight_mark_pins_fixed` | 批量将已修复的 `open` 图钉流转为 `fixed`（待人类验收）并附带修改说明 |
| `pinsight_get_errors` | 获取编译报错、运行时异常栈、`console.error`（含 `stale` 新鲜度标记）与非阻塞警告 |

## 快速接入 MCP（Claude Code / Cursor）

1. 先在前端 Vite + React 项目中安装并启用 [`@pinsight/vite`](https://www.npmjs.com/package/@pinsight/vite)，运行 `pnpm dev`。
2. 在 Agent 的 MCP 配置中加入：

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

## CLI 子命令

```bash
# 启动 stdio MCP Server（由 Coding Agent 自动调用）
npx -y pinsight mcp

# 安装 ui-explore Design Skill（支持 dsh / claude / cursor）
npx pinsight init-skill --target claude

# 查看当前工作区验证指标（打回率、投递摩擦中位数、探索→精修组合使用率）
npx pinsight stats

# 独立启动画布服务（无 Vite 场景）
npx pinsight serve
```

## License

MIT
