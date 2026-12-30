# hono-jwt · Hono 会话与独立票据

从 `hono-jwt/createHonoJwt` 默认导入工厂。宿主提供对等依赖 Hono。库使用 Web Crypto，运行环境需提供 `crypto.subtle`。

## 在切片内定义

`createHonoJwt<E, Payload>(c => ({ ... }))` 返回一组可独立传递的函数。挂载路由时创建一次。每次调用会话或票据方法时，工厂用当前 Hono 上下文求值一次配置。请求数据留在本次回调中。

```ts
import { Hono } from 'hono'
import createHonoJwt from 'hono-jwt/createHonoJwt'

type SessionPayload = { userId: string }
type PiEnv = { Variables: SessionPayload & { signal: AbortSignal } }

declare function readSecret(): string
declare function readVersion(userId: string): string | undefined
declare function writeVersion(userId: string, version: string | undefined): undefined

const jwt = createHonoJwt<PiEnv, SessionPayload>(c => ({
  secret: readSecret,
  apiPathPrefix: '/pi-ai',
  authorizationHeader: 'X-Pi-Authorization',
  maxAge: 86400,
  session: { key: 'userId', get: readVersion, set: writeVersion },
  payload(data) {
    if (!data || typeof data !== 'object' || !('userId' in data) || typeof data.userId !== 'string') return null
    c.set('userId', data.userId)
    return { userId: data.userId }
  },
}))

const app = new Hono<PiEnv>()
  .use('/pi-ai/pi/*', jwt.middleware)
  .get('/pi-ai/pi/me', c => c.json({ userId: c.var.userId }))
```

- `E` 决定 Hono 上下文，`Payload` 决定会话签发和复验的数据。两者可以独立定义。
- `secret` 可用字符串或同步、异步取值函数。密钥只从服务端可信配置读取。`apiPathPrefix` 是会话受众和 Cookie 路径，按完整路径段匹配。`maxAge` 以秒计。
- 验签后 `payload(data)` 接收 `unknown`。业务方检查字段和账号状态，按需通过闭包中的 `c.set` 写入身份。成功返回校验后的对象，失败返回 `null`，支持异步。角色与额度由业务切片另行检查。

## 会话

- 登录成功后调用 `await jwt.issue(c, { userId })`。显式传入身份字段，避免把 `signal` 等请求变量写入令牌。方法返回 JWT 并设置 HttpOnly、SameSite=Strict 的 Cookie，HTTPS 下附加 Secure。
- `jwt.middleware` 在受保护的处理函数之前挂载。手动复验或 SSE 复验使用 `await jwt.verify(c)`，得到校验后的 `Payload`。`authorizationHeader` 必填，使用 `Authorization` 或 `X-名称-Authorization`。本层只读取指定的 Bearer 请求头，未传才查本层 Cookie。多个中间件叠加时使用独立路径、请求头和会话版本，业务层须比对前一层已验证的 userId。
- 验证失败默认返回 401。可在配置回调里提供 `onUnauthorized()`，通过闭包中的 `c` 返回自定义 Response。
- `await jwt.clearCookie(c)` 只清除当前浏览器的 Cookie。

## 按需启用会话撤销

省略 `session` 时，签发和验证使用原始业务数据，`await jwt.logout(c)` 只清除 Cookie。调用 `jwt.revoke` 会抛出配置错误。

配置 `session` 后，`key` 指定身份字段，其值须为非空字符串。宿主提供同步的 `get(id)` 和 `set(id, version)`，读不到版本时返回 `undefined`，写入 `undefined` 表示删除。存储跟随各自的账号系统，避免不同受众共用同一份版本数据。

- `issue` 自动生成或复用版本。同一账号的多个登录共享版本，各自按签发时间过期。
- `sessionVersion` 是库管理的保留字段。工厂验证版本后将它移除，业务 `payload` 回调和 `verify` 返回值只含业务身份。不要将版本放入 Hono 的 Variables。
- `await jwt.logout(c)` 撤销当前请求所验证的版本，并清除 Cookie。旧请求无法撤销新登录的版本。
- `jwt.revoke(c, userId)` 同步撤销目标账号的全部登录，保留调用者的 Cookie。本人改密后可再调用 `await jwt.clearCookie(c)`。

## 独立票据

```ts
const ticket = await jwt.signToken(c, {
  apiPathPrefix: '/pi-ai/auth/invite/register',
  maxAge: 300,
  payload: { inviteId },
})
```

签发时传入当前请求的 `c` 以取得密钥。票据的受众使用目标接口的完整路径。目标接口调用 `await jwt.verifyToken(c, ticket)`，按 `c.req.path` 精确匹配并返回 `Record<string, unknown> | null`。独立票据不写 Cookie，也不执行会话回调。业务方校验字段和归属后核销票据。
