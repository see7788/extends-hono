# Hono 应用

端口在 `vite.config.ts` 定义一次，交给 `hono-vite-config/plugin2` 校验并生成运行时。不要另建 `routers/env` 或读取 `process.env.PORT`。项目使用 `ubuntu-lib` 时，最后用同一个端口挂载 `new Ports(port).writeFilePlugin({ port })`，收集其他插件的配置。

## 服务端业务切片

按元数据模型或独立业务命名切片。每个切片默认只建 `index.ts`，只在需要时增加另外两个文件。不要照着示例凑齐三个文件。

```text
routers/category/
├── index.ts   // 完整路由、中间件、派生校验和本切片的私有逻辑
├── zod.ts     // 可选，定义独立的元数据模型或配置模型
└── store.ts   // 可选，定义需要由父级仓库组合的状态和操作
```

- 该限制适用于业务切片内部。独立业务另建切片。不要按技术职责再拆出 `verify.ts`、`session.ts`、`middleware.ts`、`service.ts`、`utils.ts` 或 `types.ts`。已有 SDK 提供的状态和方法直接使用。
- 切片用 `.basePath()` 或完整路径声明路由，父级用 `.route('/', routes)` 组合。前端用 `import type` 引用具体切片的路由类型创建 `hc`，避免依赖应用总入口。
- 每个文件只有一个运行时默认导出。只有路由时直接导出 Hono 实例，前端用 `hc<typeof category>`。同时提供路由和鉴权中间件时，优先 `export default { routes, verify }`，父级挂载 `admin.routes`，前端用 `hc<typeof admin.routes>`。保留已有实例导出时同步核对调用方的类型。
- 鉴权中间件写在所属切片的 `index.ts`。主入口显式用 `.use(...)` 保护后续路由。中间件按登录状态区分公开入口、未登录请求和已登录请求。浏览器采用 HttpOnly Cookie 时，由服务端设置、校验和清除，前端不手动读写 Cookie 或另存 JWT。

## Zod 模型

- 切片的 `zod.ts` 只允许必要的 import 和一个 `export default z.object({ ... })`。表切片定义完整的一行，配置切片定义完整的一份配置。字段约束直接写在字段上。
- 禁止额外声明变量、函数、类型或其他 schema。禁止命名导出和导出 schema 集合。
- 新增、更新、筛选、批量等派生校验在对应路由文件中用模型组合。需要行类型时在消费文件内使用 `z.infer<typeof model>`。禁止从路由反向推导仓库类型。

有仓库时，切片的 `store.ts` 只默认导出创建函数，供直接父级仓库组合。路由按需使用应用主仓库和本级模型。Vite 注入的初始配置和仅在进程内使用的私有状态无需专门建仓库或写文件。口令只注入服务端。
