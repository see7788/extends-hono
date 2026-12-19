# hono-vite-config

使用一份 Vite 配置运行一个 Hono 服务端和一个或多个 React 渲染项目。业务端口在开发和生产中始终不变；开发期由 Vite 提供 React 与 HMR，并把业务请求代理到隐藏的 Hono 端口。插件不依赖 Hono 的 Vite 插件。

接入时使用目标项目现有的包管理器声明 `hono-vite-config` 和实际用到的 peer dependencies；不要假定目标项目使用 pnpm。以下公开入口是完整黑盒契约，调用方不复制其内部实现。

## 固定入口

```text
hono-vite-config/
├─ plugin2.ts  # 创建开发服务和构建目标
└─ hono.ts     # 开发与生产共用的 TypeScript 模板
```

具体项目的运行时产物由插件统一生成到：

```text
declare/hono.ts
```

模板保留 `Development` 和 `Production` 两个命名空间，各自定义 `port` 和 `honoServer`。Vite 解析配置后，插件通过 AST 将 `environment` 绑定到对应的命名空间，默认导出只包含选中的实现和公共成员。

项目通过 Vite 配置决定 `root` 和 `build.outDir`。插件在内存中生成各页面的 HTML 入口，构建后页面和服务端入口分别位于输出目录的 `<React 包名>/index.html` 和 `<Hono 包名>/index.js`。

开发时由 Vite 提供 HTML、静态资源和热更新。每个 React 项目的 `public` 目录挂载在 `/<包名>/` 下。Vite 先查找静态文件，再将页面请求回退到该项目的入口。Hono 复用内部监听器处理业务请求。生产时 Hono 从 Vite 最终的 `build.outDir` 提供静态资源，默认目录为 `dist`。

默认导出包含 `honoServer`、`honoUrl`、`host`、`origin` 和 `port`。开发环境的 `port` 是插件自动分配的内部 Hono 端口，`origin` 始终由主机和业务端口组合。插件将 React 包名生成为显式联合类型 `ProjectName`，纯 Hono 项目使用 `never`。

HTML 模板由 Eta 渲染，当前可消费 `it.title`、`it.entry` 和 `it.projects`；`it.projects` 只包含经过校验的 React 项目 URL 名称，不包含本地文件路径。`it.entry` 可以指向 `.ts` 或 `.tsx`，由 Vite 在开发和构建阶段转换，浏览器本身不会直接执行 TypeScript。

## Vite 配置

```ts
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import honoReact2 from "hono-vite-config/plugin2";

export default defineConfig({
  plugins: [
    react(),
    honoReact2({
      hono: {
        external: [],
        path: "./src/index.ts",
        port: 3000,
      },
      renderer: {
        paths: [
          "./libs/frontend/index.tsx",
          "./libs/admin/index.tsx",
        ],
      },
    }),
  ],
});
```

配置契约：

- `hono.path` 和 `renderer.paths` 使用以 `.` 开始的相对路径，分别指向 `.ts` 和 `.tsx` 入口。
- `hono.port` 是开发与生产共用的业务端口，取值为 1 到 65535 的整数。插件在开发时自动分配内部端口，构建后由 Hono 直接监听业务端口。
- `hono.external` 只放必须由 Node 在运行时加载的原生或 CommonJS 依赖；运行应用必须直接声明这些依赖。
- 纯 Hono 项目使用 `renderer.paths: []`。
- 插件从 React 入口所在目录向上查找最多三级，取最近的 `package.json#name` 作为 URL 路径和输出子目录。各项目名称必须唯一。
- `honoReact2()` 返回单个 Vite 插件，直接放入 `plugins`。
- React 转换由目标项目的 `@vitejs/plugin-react` 提供。
- React 项目不得提供 `index.html`；插件在开发和构建期间生成最小 HTML。
- 不在项目中手工拼接开发端口、生产端口、页面路径或构建输出路径。

## Hono 入口

```ts
import hono from "./declare/hono";
import routers from "./routers";

const server = hono.honoServer(routers);

// 项目可在这里为同一个 server 注入 WebSocket、监听事件等能力。
export default server;
```

Hono 服务器由项目入口调用 `honoServer` 创建并默认导出；插件只负责在开发期加载项目入口、在构建期把它作为 Node 入口。开发时 Hono 监听隐藏端口，Vite 监听业务端口并代理业务请求；生产入口则由 Hono 直接监听业务端口并提供 API、静态资源及 SPA 回退。

`honoServer(app: Hono)` 返回真实 Node Server，项目可以在默认导出前为它注入 WebSocket 或其他 Node 服务能力。开发期始终保留同一个 Node Server；Vite SSR HMR 只重新执行受影响的模块并替换 Hono 请求应用，不关闭监听端口或既有连接。生产请求先经过 Hono 路由，仅在响应为 404 时继续处理 React 静态资源与 SPA 回退。调用方不得再创建第二套监听。

## 页面地址

```ts
import hono from "./declare/hono";

const frontendUrl = hono.honoUrl("frontend");
```

`honoUrl` 的参数必须等于目标 React 项目的 `package.json#name`，禁止调用方重新拼接 origin、端口或路径。
