import type { Context, Env, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { sign, verify } from 'hono/jwt'
import { encodeBase64Url } from 'hono/utils/encode'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export default function createHonoJwt<E extends Env, Payload extends object>(options: (c: Context<E>) => {
  secret: string | (() => string | Promise<string>)
  /** 会话受众和 Cookie 路径。 */
  apiPathPrefix: string
  /** 当前层的 Bearer 请求头。多层鉴权时各用不同名称。 */
  authorizationHeader: 'Authorization' | `X-${string}-Authorization`
  /** 签发有效期，单位为秒。 */
  maxAge: number
  /** 按需启用账号级会话撤销。读写必须同步，同一账号的有效登录共用一个版本。 */
  session?: {
    key: keyof Payload & string
    get(id: string): string | undefined
    set(id: string, version: string | undefined): undefined
  }
  /** 验签后校验业务身份，按需写入 c，拒绝时返回 null。 */
  payload: (data: unknown) => Payload | null | Promise<Payload | null>
  onUnauthorized?(): Response | undefined | Promise<Response | undefined>
}) {
  type Config = ReturnType<typeof options>
  type Target = Pick<Config, 'apiPathPrefix' | 'maxAge'>
  type Claims<T extends object> = { aud: string, exp: number, payload: T }

  function checkTarget({ apiPathPrefix, maxAge }: Target) {
    if (!apiPathPrefix.startsWith('/') || /[?#;\\\s]/.test(apiPathPrefix))
      throw new TypeError('令牌路径前缀无效')
    if (!Number.isSafeInteger(maxAge) || maxAge <= 0) throw new TypeError('令牌有效期无效')
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  async function getSecret({ secret }: Config) {
    const value = typeof secret === 'function' ? await secret() : secret
    if (typeof value !== 'string' || !value) throw new TypeError('JWT 密钥不能为空')
    return value
  }

  async function cookieName(path: string) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path))
    return 'jwt_' + encodeBase64Url(digest).replace(/=+$/, '')
  }

  function cookieOptions(c: Context<E>, path: string) {
    return { path, httpOnly: true, sameSite: 'Strict' as const, secure: new URL(c.req.url).protocol === 'https:' }
  }

  async function write<T extends object>(config: Config, payload: T, target: Target = config) {
    checkTarget(target)
    if (!isRecord(payload)) throw new TypeError('令牌数据必须是对象')
    const exp = Math.floor(Date.now() / 1000) + target.maxAge
    if (!Number.isSafeInteger(exp)) throw new TypeError('令牌到期时间无效')
    const claims: Claims<T> = { aud: target.apiPathPrefix, exp, payload }
    return sign(claims, await getSecret(config), 'HS256')
  }

  async function read(config: Config, token: string, aud: string): Promise<Claims<Record<string, unknown>> | null> {
    const claims = await verify(token, await getSecret(config), { alg: 'HS256', aud }).catch(() => null)
    if (!claims || claims.aud !== aud) return null
    const { exp, payload } = claims
    if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || !isRecord(payload)) return null
    return { aud, exp, payload }
  }

  // 仅保留本次请求通过验证的版本，旧请求不能撤销后来签发的新会话。
  const verified = new WeakMap<Context<E>, { id: string, version: string }>()

  async function unauthorized({ onUnauthorized }: Config): Promise<never> {
    const res = await onUnauthorized?.()
    if (res) throw new HTTPException(res.status as ContentfulStatusCode, { res })
    throw new HTTPException(401, { message: '令牌无效' })
  }

  async function verifySession(c: Context<E>, config: Config): Promise<Payload> {
    checkTarget(config)
    const { apiPathPrefix, payload, session } = config
    const { path } = c.req
    if (path !== apiPathPrefix && !path.startsWith(apiPathPrefix.endsWith('/') ? apiPathPrefix : apiPathPrefix + '/'))
      return unauthorized(config)

    // 本层请求头存在时不回退到 Cookie。
    const header = c.req.header(config.authorizationHeader)
    const token = header === undefined ? getCookie(c, await cookieName(apiPathPrefix)) : /^Bearer +([^\s,]+)$/i.exec(header)?.[1]
    const claims = token && await read(config, token, apiPathPrefix)
    if (!claims) return unauthorized(config)

    let data = claims.payload
    let active
    if (session) {
      const { sessionVersion, ...fields } = data
      const id = fields[session.key]
      if (typeof id !== 'string' || !id || typeof sessionVersion !== 'string' || !sessionVersion
        || session.get(id) !== sessionVersion) return unauthorized(config)
      active = { id, version: sessionVersion }
      data = fields
    }
    const identity = await payload(data)
    if (!isRecord(identity)) return unauthorized(config)
    if (active) verified.set(c, active)
    return identity
  }

  async function clearCookie(c: Context<E>, config: Config) {
    checkTarget(config)
    const { apiPathPrefix } = config
    deleteCookie(c, await cookieName(apiPathPrefix), cookieOptions(c, apiPathPrefix))
  }

  const middleware: MiddlewareHandler<E> = async (c, next) => {
    await verifySession(c, options(c))
    await next()
  }

  return {
    middleware,
    verify(c: Context<E>) {
      return verifySession(c, options(c))
    },

    async issue(c: Context<E>, data: Payload) {
      const config = options(c)
      const { apiPathPrefix, maxAge, session } = config
      let payload = data
      if (session) {
        checkTarget(config)
        const id = data[session.key]
        if (typeof id !== 'string' || !id || 'sessionVersion' in data)
          throw new TypeError('会话身份无效或含有保留字段 sessionVersion')
        let version = session.get(id)
        if (!version) {
          version = crypto.randomUUID()
          session.set(id, version)
        }
        payload = { ...data, sessionVersion: version }
      }
      const token = await write(config, payload)
      setCookie(c, await cookieName(apiPathPrefix), token, { ...cookieOptions(c, apiPathPrefix), maxAge })
      return token
    },

    /** 撤销当前登录版本并清除 Cookie。未启用版本管理时仅清除 Cookie。 */
    async logout(c: Context<E>) {
      const config = options(c)
      const { session } = config
      if (session) {
        if (!verified.has(c)) await verifySession(c, config)
        const active = verified.get(c)
        if (!active || session.get(active.id) !== active.version) return unauthorized(config)
        session.set(active.id, undefined)
        verified.delete(c)
      }
      await clearCookie(c, config)
    },

    /** 使目标账号的全部会话失效，保留当前请求的 Cookie。 */
    revoke(c: Context<E>, id: string) {
      const { session } = options(c)
      if (!session) throw new TypeError('未启用会话撤销')
      if (session.get(id) !== undefined) session.set(id, undefined)
    },

    clearCookie(c: Context<E>) {
      return clearCookie(c, options(c))
    },

    /** 目标接口的独立票据，使用当前请求的密钥，不写 Cookie。 */
    signToken<T extends object>(c: Context<E>, target: Target & { payload: T }) {
      return write(options(c), target.payload, target)
    },

    /** 只匹配当前接口，不执行会话回调。业务方负责核对字段和核销。 */
    async verifyToken(c: Context<E>, token: string) {
      const claims = await read(options(c), token, c.req.path)
      return claims?.payload ?? null
    },
  }
}
