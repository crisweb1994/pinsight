---
name: ui-explore
description: 在 Vite + React 前端项目中通过 pinsight 画布并行生成 2–3 套正交差异化的 UI 探索方案，复用项目真实组件库与样式，并在定稿后平滑移交落入 src/ 真实工程。
---

# `ui-explore` Design Skill（M0）

当用户要求“探索几种方案 / 比稿 / 设计一个新页面或改版方案”时，严格按以下 4 个步骤执行：

## Step 0：环境准备 — 检查并生成 `.pinsight/preview.tsx`

1. 检查 `<workspaceRoot>/.pinsight/preview.tsx` 是否存在；若已存在则跳过。
2. 若不存在，阅读项目 `package.json`、`src/main.tsx`（或 `src/App.tsx`），提取：
   * 全局样式导入（如 `import '../src/index.css'`）；
   * UI 组件库 Provider（如 AntD `ConfigProvider`、MUI `ThemeProvider`、shadcn Tooltip/Theme Provider）；
   * 数据/状态/国际化 Provider（如 `QueryClientProvider`、Store Provider、`I18nextProvider`）。
3. 按以下签名生成 `.pinsight/preview.tsx`：
   ```tsx
   import React from 'react';
   import '../src/index.css';

   export default function Preview({ children }: { children: React.ReactNode }) {
     // 如项目使用 react-router，仅使用 MemoryRouter：
     // return <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>;
     return <>{children}</>;
   }
   ```
4. **硬性禁令**：`preview.tsx` **严禁**引入宿主的 `<BrowserRouter>`、`<RouterProvider>`、业务路由表或登录鉴权守卫！需要路由上下文时一律改用 `<MemoryRouter initialEntries={['/']}>`。

## Step 1：正交差异矩阵先行（`.pinsight/<topic>/plan.json`）

编写任何组件代码前，**必须先写入** `.pinsight/<topic>/plan.json`（默认 3 套方案 `v1`、`v2`、`v3`）：

```json
{
  "schemaVersion": 1,
  "topic": "<topic>",
  "promptSummary": "一句话概括本次探索目标",
  "variants": [
    {
      "variant": "v1",
      "title": "方案一名称",
      "dimensions": {
        "layout": "左右分栏主从视图",
        "interaction": "行内直接编辑",
        "density": "compact"
      }
    }
  ],
  "createdAt": 1700000000000
}
```

**防同质化自检**：任意两套方案在 `layout`（布局拓扑）、`interaction`（核心交互路径）、`density`（信息密度）三个维度中，必须至少有 **2 个维度实质互斥**，严禁仅换配色敷衍。

## Step 2：严格顺序落盘生成各方案

对每个 `<variant>` 目录 `.pinsight/<topic>/<variant>/`：
1. **复用真实资产**：优先导入宿主 `src/components/` 与项目已安装的 UI 组件库及 Design Tokens；
2. **禁止真实写请求**：所有示例数据统一写在 `<variant>/mock.ts`，不得调用生产/后端写接口；
3. **严格写入顺序（防半成品挂载）**：
   * 先写入 `mock.ts`、`index.tsx`（默认导出 `export default function Variant()`）及其他子组件；
   * **最后一步**再写入 `meta.json`（画布服务以 `meta.json` 出现且 `entry` 存在作为挂载触发信号）：
     ```json
     {
       "schemaVersion": 1,
       "title": "方案名称",
       "summary": "200字以内设计说明",
       "entry": "index.tsx",
       "dimensions": {
         "layout": "...",
         "interaction": "...",
         "density": "compact"
       }
     }
     ```
4. 严禁直接修改 `.pinsight/canvas.json` 或 `.pinsight/pins.json`（由画布服务单写者维护）。

## Step 3：编译与视觉自检收尾

1. 全部方案写入完成后，调用 MCP 工具 `pinsight_get_overview` 与 `pinsight_get_errors`：
   * 确认所有方案无编译报错（`compileErrors` 为空）；若有错立即修复；
   * 若环境安装了 Chrome DevTools MCP / Playwright MCP，可按需打开 `previewUrl` 做首屏视觉自检。
2. 向用户输出带 Token 的 `canvasUrl` 链接及各方案核心差异摘要。
3. 当用户选定方案并点击「移交落入真实工程」后，按宿主 `src/` 路由与 API Service 规范落地代码，完成后明确告知新注册的本地路由路径（如 `/orders/new`），便于用户添加到画布继续使用 DOM 图钉做 1→100 精修。
