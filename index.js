/*
 * dsh-account-freechat — Host half.
 *
 * 1. 账户侧：通过 Harness 的 deepseekAccount 服务读取余额 / 赠金 / 充值链接。
 * 2. 用量侧：把会话日志里 assistant/message 的 token usage 按可配置单价折算成金额，
 *    分别给出「今日」和「当前对话」两个估算值。
 * 3. 免费对话侧：确保 freechat 工作区存在，返回 workspaceId 供客户端打开会话。
 *
 * 客户端通过本插件注册的 /dsh-account-freechat/* 路由取数据，不直接触碰 Host 服务。
 * 所有金额都是估算值：DSH 的账户服务只暴露余额，不暴露逐日账单。
 */
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-account-freechat'
export const inject = ['webServer']

const ROUTE = '/dsh-account-freechat'
const CHAT_URL = 'https://chat.deepseek.com/'
const TOP_UP_FALLBACK = 'https://platform.deepseek.com/top_up'
const USAGE_FALLBACK = 'https://platform.deepseek.com/usage'
const BALANCE_CACHE_MS = 60_000
const BASELINE_CACHE_MS = 60_000

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  return join(homedir(), '.dsh')
}

function dayKey(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function dayStartOf(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function num(value) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function decodeAmount(value) {
  const n = Number(String(value ?? '').replace(/[^0-9.eE+-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

function round(value, digits = 6) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function send(res, status, payload) {
  let body
  try {
    body = JSON.stringify(payload)
  } catch {
    body = '{"ok":false,"error":"serialize"}'
  }
  if (!res.headersSent) {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
  }
  res.end(body)
}

function clientMeta() {
  return {
    version: '1.0.0',
    locale: process.env.DSH_LOCALE || 'zh-CN',
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  }
}

const PRICING_KEYS = ['inputPerMillion', 'cacheReadPerMillion', 'cacheWritePerMillion', 'outputPerMillion']
const OFFICIAL_PEAK = {
  inputPerMillion: 2,
  cacheReadPerMillion: 0.04,
  cacheWritePerMillion: 2,
  outputPerMillion: 8,
}
const OFFICIAL_IDLE = {
  inputPerMillion: 1,
  cacheReadPerMillion: 0.02,
  cacheWritePerMillion: 1,
  outputPerMillion: 4,
}

function readRates(raw, fallback) {
  const rates = { ...fallback }
  if (!raw || typeof raw !== 'object') return rates
  for (const key of PRICING_KEYS) {
    const value = raw[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) rates[key] = value
  }
  return rates
}

function normalizeOptions(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const rawPricing = raw.pricing && typeof raw.pricing === 'object' ? raw.pricing : {}
  let peak = { ...OFFICIAL_PEAK }
  let idle = { ...OFFICIAL_IDLE }
  if (rawPricing.peak || rawPricing.idle) {
    peak = readRates(rawPricing.peak, OFFICIAL_PEAK)
    idle = readRates(rawPricing.idle, OFFICIAL_IDLE)
  } else if (PRICING_KEYS.some((key) => typeof rawPricing[key] === 'number')) {
    // 兼容旧配置：一组固定单价同时用于高峰和空闲。
    const flat = readRates(rawPricing, OFFICIAL_PEAK)
    peak = { ...flat }
    idle = { ...flat }
  }
  const pricing = {
    currency: typeof rawPricing.currency === 'string' && rawPricing.currency.trim() ? rawPricing.currency.trim() : 'CNY',
    peak,
    idle,
    timeZone: 'Asia/Shanghai',
  }
  return {
    pricing,
    chatUrl: typeof raw.chatUrl === 'string' && /^https?:\/\//i.test(raw.chatUrl) ? raw.chatUrl : CHAT_URL,
    freechatDir:
      typeof raw.freechatDir === 'string' && raw.freechatDir.trim() !== ''
        ? raw.freechatDir.trim()
        : join(dshHome(), 'freechat'),
  }
}

/*
 * DeepSeek 官方峰谷价：北京时间周一至周五 9:00-12:00、14:00-18:00 为高峰，
 * 其余时段（含周末）为空闲价。中国法定节假日没有内置日历，节假日会按工作日
 * 峰价估算——只会偏高，不会偏低。
 */
const peakFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  weekday: 'short',
  hour: '2-digit',
  hour12: false,
})
let peakHourKey = NaN
let peakHourValue = false

function isPeakTime(time) {
  const stamp = Number(time)
  if (!Number.isFinite(stamp)) return false
  const hourKey = Math.floor(stamp / 3_600_000)
  if (hourKey === peakHourKey) return peakHourValue
  peakHourKey = hourKey
  try {
    const parts = peakFormatter.formatToParts(new Date(stamp))
    const weekday = (parts.find((part) => part.type === 'weekday') || {}).value || ''
    const hour = Number((parts.find((part) => part.type === 'hour') || {}).value)
    peakHourValue = weekday !== 'Sat' && weekday !== 'Sun' && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))
  } catch {
    peakHourValue = false
  }
  return peakHourValue
}

function emptyTokens() {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 }
}

function addUsage(tokens, usage) {
  const input = num(usage?.inputTokens)
  const cacheRead = num(usage?.cacheReadTokens)
  const cacheWrite = num(usage?.cacheWriteTokens)
  const output = num(usage?.outputTokens)
  tokens.input += input
  tokens.cacheRead += cacheRead
  tokens.cacheWrite += cacheWrite
  tokens.output += output
  tokens.total += input + cacheRead + cacheWrite + output
}

function costOfUsage(usage, time, pricing) {
  const rates = isPeakTime(time) ? pricing.peak : pricing.idle
  return (
    (num(usage?.inputTokens) * rates.inputPerMillion +
      num(usage?.cacheReadTokens) * rates.cacheReadPerMillion +
      num(usage?.cacheWriteTokens) * rates.cacheWritePerMillion +
      num(usage?.outputTokens) * rates.outputPerMillion) /
    1_000_000
  )
}

function sumTokens(into, from) {
  into.input += from.input
  into.cacheRead += from.cacheRead
  into.cacheWrite += from.cacheWrite
  into.output += from.output
  into.total += from.total
}

function sessionEvents(session) {
  if (!session || typeof session !== 'object') return []
  try {
    if (typeof session.ownEvents === 'function') {
      const own = session.ownEvents()
      if (Array.isArray(own)) return own
    }
  } catch {
    /* fall through */
  }
  try {
    if (typeof session.snapshotEvents === 'function') {
      const all = session.snapshotEvents(0)
      if (Array.isArray(all)) return all
    }
  } catch {
    /* empty */
  }
  return []
}

/* ------------------------------------------------------------------ */
/* 用量账本：今日 + 当前会话                                            */
/* ------------------------------------------------------------------ */

function createUsageLedger(ctx, options) {
  const pricing = options.pricing
  let day = ''
  let since = 0
  /** @type {Map<string, {tokens: ReturnType<typeof emptyTokens>, spend: number, steps: number, turns: number, lastSeq: number}>} */
  let bySession = new Map()
  let baselineAt = 0
  let baselinePromise = null
  let baselineError = null
  let generation = 0

  function roll() {
    const now = new Date()
    const next = dayKey(now)
    if (next === day && since !== 0) return
    day = next
    since = dayStartOf(now)
    bySession = new Map()
    baselineAt = 0
    baselinePromise = null
    baselineError = null
    generation += 1
  }

  function foldEvents(events, fromTime) {
    const tokens = emptyTokens()
    let spend = 0
    let steps = 0
    let turns = 0
    let lastSeq = 0
    for (const event of events) {
      if (!event || typeof event !== 'object') continue
      if (typeof event.seq === 'number' && event.seq > lastSeq) lastSeq = event.seq
      if (event.type === 'turn/start') turns += 1
      if (event.type !== 'assistant/message') continue
      const usage = event.data && event.data.usage
      if (!usage) continue
      const time = Number(event.time)
      if (Number.isFinite(time) && time < fromTime) continue
      addUsage(tokens, usage)
      spend += costOfUsage(usage, time, pricing)
      steps += 1
    }
    return { tokens, spend, steps, turns, lastSeq }
  }

  function foldSession(session) {
    return foldEvents(sessionEvents(session), since)
  }

  function observe(session, event) {
    if (!event || event.type !== 'assistant/message') return
    if (!event.data || !event.data.usage) return
    roll()
    const time = Number(event.time)
    if (Number.isFinite(time) && time < since) return
    const id = session && session.id
    if (!id) return
    let entry = bySession.get(id)
    if (!entry) {
      entry = foldSession(session)
      bySession.set(id, entry)
    }
    if (typeof event.seq === 'number' && event.seq <= entry.lastSeq) return
    addUsage(entry.tokens, event.data.usage)
    entry.spend += costOfUsage(event.data.usage, event.time, pricing)
    entry.steps += 1
    if (typeof event.seq === 'number' && event.seq > entry.lastSeq) entry.lastSeq = event.seq
  }

  function liveSessions() {
    const store = ctx.get('sessions')
    if (!store || typeof store.list !== 'function') return []
    try {
      const list = store.list()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  async function readSnapshot(query, id) {
    const snapshot = await query.readSession(id)
    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    const inherited = Number(snapshot?.inheritedEventCount)
    const start = Number.isFinite(inherited) && inherited > 0 ? inherited : 0
    return events.slice(start)
  }

  async function baseline() {
    roll()
    const now = Date.now()
    if (!baselinePromise && baselineAt > 0 && now - baselineAt < BASELINE_CACHE_MS) return
    if (baselinePromise) return baselinePromise
    const startedFor = generation
    baselinePromise = (async () => {
      const query = ctx.get('sessionQuery')
      const live = new Map()
      for (const session of liveSessions()) {
        if (session && session.id) live.set(session.id, session)
      }
      if (query && typeof query.listSessions === 'function' && typeof query.readSession === 'function') {
        const records = await query.listSessions()
        for (const record of Array.isArray(records) ? records : []) {
          if (startedFor !== generation) return
          const id = record?.header?.id
          if (!id || bySession.has(id)) continue
          if (live.has(id)) {
            bySession.set(id, foldSession(live.get(id)))
            continue
          }
          const createdAt = Number(record.header?.createdAt)
          if (Number.isFinite(createdAt) && createdAt < since) continue
          try {
            bySession.set(id, foldEvents(await readSnapshot(query, id), since))
          } catch {
            /* one unreadable log must not abort the day total */
          }
        }
      }
      if (startedFor !== generation) return
      for (const [id, session] of live) {
        if (!bySession.has(id)) bySession.set(id, foldSession(session))
      }
      baselineAt = Date.now()
      baselineError = null
    })()
      .catch((error) => {
        if (startedFor !== generation) return
        baselineError = String(error?.message || error)
        baselineAt = Date.now() - BASELINE_CACHE_MS + 5_000
      })
      .finally(() => {
        if (startedFor === generation) baselinePromise = null
      })
    return baselinePromise
  }

  function totals() {
    const tokens = emptyTokens()
    let spend = 0
    let steps = 0
    let turns = 0
    for (const entry of bySession.values()) {
      sumTokens(tokens, entry.tokens)
      spend += entry.spend
      steps += entry.steps
      turns += entry.turns
    }
    return { spend: round(spend), tokens, steps, turns, sessions: bySession.size }
  }

  async function today() {
    roll()
    try {
      await Promise.race([baseline(), new Promise((resolve) => setTimeout(resolve, 4000))])
    } catch {
      /* partial totals are still useful */
    }
    return {
      ...totals(),
      currency: pricing.currency,
      estimated: true,
      since,
      day,
      error: baselineError,
      updatedAt: Date.now(),
    }
  }

  async function sessionCost(sessionId) {
    roll()
    if (!sessionId) return null
    let session = null
    const store = ctx.get('sessions')
    if (store && typeof store.get === 'function') {
      try {
        session = store.get(sessionId)
      } catch {
        session = null
      }
    }
    if (session) {
      const folded = foldEvents(sessionEvents(session), 0)
      return {
        found: true,
        sessionId,
        spend: round(folded.spend),
        tokens: folded.tokens,
        steps: folded.steps,
        turns: folded.turns,
        currency: pricing.currency,
        estimated: true,
      }
    }
    const query = ctx.get('sessionQuery')
    if (query && typeof query.readSession === 'function') {
      try {
        const folded = foldEvents(await readSnapshot(query, sessionId), 0)
        return {
          found: true,
          sessionId,
          spend: round(folded.spend),
          tokens: folded.tokens,
          steps: folded.steps,
          turns: folded.turns,
          currency: pricing.currency,
          estimated: true,
        }
      } catch {
        return { found: false, sessionId }
      }
    }
    return { found: false, sessionId }
  }

  function latestSession() {
    let best = null
    let bestAt = -Infinity
    for (const session of liveSessions()) {
      const at = Number(session?.header?.createdAt)
      if (!Number.isFinite(at) || at > bestAt) {
        best = session
        bestAt = Number.isFinite(at) ? at : Date.now()
      }
    }
    return best
  }

  return { observe, today, sessionCost, latestSession }
}

/* ------------------------------------------------------------------ */
/* 账户余额                                                            */
/* ------------------------------------------------------------------ */

function createAccountReader(ctx) {
  let cached = null
  let cachedAt = 0
  let pending = null

  function fallbackLinks(state) {
    return {
      topUpUrl: (state && state.links && state.links.topUpUrl) || TOP_UP_FALLBACK,
      usageUrl: (state && state.links && state.links.usageUrl) || USAGE_FALLBACK,
    }
  }

  async function read() {
    const account = ctx.get('deepseekAccount')
    if (!account) {
      return {
        available: false,
        signedIn: false,
        status: 'unavailable',
        error: '当前 profile 没有 deepseekAccount 服务',
        wallets: [],
        bonusWallets: [],
        total: null,
        currency: 'CNY',
        links: { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK },
        updatedAt: Date.now(),
      }
    }

    let state = null
    try {
      state = await account.getState()
    } catch (error) {
      return {
        available: true,
        signedIn: false,
        status: 'error',
        error: String(error?.message || error),
        wallets: [],
        bonusWallets: [],
        total: null,
        currency: 'CNY',
        links: { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK },
        updatedAt: Date.now(),
      }
    }

    const links = fallbackLinks(state)
    if (!state || state.status !== 'credential-stored') {
      cached = null
      cachedAt = 0
      return {
        available: true,
        signedIn: false,
        status: state?.status || 'signed-out',
        wallets: [],
        bonusWallets: [],
        total: null,
        currency: 'CNY',
        links,
        updatedAt: Date.now(),
      }
    }

    if (cached && cached.signedIn && Date.now() - cachedAt < BALANCE_CACHE_MS) {
      return { ...cached, links, updatedAt: cached.updatedAt }
    }

    if (pending) {
      try {
        await pending
      } catch {
        /* return whatever cache holds */
      }
      return cached ? { ...cached, links } : { available: true, signedIn: true, status: state.status, wallets: [], bonusWallets: [], total: null, currency: 'CNY', links, updatedAt: Date.now() }
    }

    pending = (async () => {
      const meta = clientMeta()
      const [profileResult, balanceResult] = await Promise.all([
        account.getProfile(meta).catch(() => null),
        account.getBalance(meta).catch(() => null),
      ])
      const profile = profileResult && profileResult.status === 'ready' ? profileResult.value : null
      const wallets =
        balanceResult && balanceResult.status === 'ready' && Array.isArray(balanceResult.value)
          ? balanceResult.value.map((wallet) => ({
              currency: String(wallet?.currency || 'CNY'),
              balance: String(wallet?.balance ?? '0'),
              amount: decodeAmount(wallet?.balance),
            }))
          : []
      const bonusWallets =
        balanceResult && balanceResult.status === 'ready' && Array.isArray(balanceResult.bonusWallets)
          ? balanceResult.bonusWallets.map((wallet) => ({
              currency: String(wallet?.currency || 'CNY'),
              balance: String(wallet?.balance ?? '0'),
              amount: decodeAmount(wallet?.balance),
            }))
          : []
      const all = [...wallets, ...bonusWallets]
      const preferred = all.filter((wallet) => wallet.currency === 'CNY')
      const picked = preferred.length > 0 ? preferred : all
      const currency = picked.length > 0 ? picked[0].currency : 'CNY'
      const total = picked.reduce((sum, wallet) => sum + (Number.isFinite(wallet.amount) ? wallet.amount : 0), 0)
      cached = {
        available: true,
        signedIn: true,
        status: state.status,
        name: profile?.name ?? null,
        contact: profile?.contact ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
        wallets,
        bonusWallets,
        total: all.length > 0 ? round(total, 4) : null,
        currency,
        links,
        balanceReady: wallets.length > 0 || bonusWallets.length > 0,
        error: null,
        updatedAt: Date.now(),
      }
      cachedAt = Date.now()
    })()

    try {
      await pending
    } catch (error) {
      cached = {
        available: true,
        signedIn: true,
        status: state.status,
        wallets: [],
        bonusWallets: [],
        total: null,
        currency: 'CNY',
        links,
        error: String(error?.message || error),
        updatedAt: Date.now(),
      }
    } finally {
      pending = null
    }
    return cached ? { ...cached, links } : { available: true, signedIn: true, status: state.status, wallets: [], bonusWallets: [], total: null, currency: 'CNY', links, updatedAt: Date.now() }
  }

  return { read }
}

/* ------------------------------------------------------------------ */
/* freechat 工作区                                                     */
/* ------------------------------------------------------------------ */

/*
 * 网页版只需要一个稳定的目录作为 webview 分区键（cwd:<path>），
 * 不再把它注册成 DSH 工作区——侧栏里不会再有 freechat 这一项。
 */
async function ensureFreechat(_ctx, options) {
  const path = options.freechatDir
  await mkdir(path, { recursive: true })
  return { workspaceId: null, path, title: 'freechat', created: false }
}

function normalizePath(value) {
  const text = String(value || '')
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/g, '')
  return process.platform === 'win32' ? text.toLowerCase() : text
}

/**
 * 判断当前会话是不是挂在 freechat 工作区下。用于客户端在用户点击
 * 侧栏 freechat 工作区时自动弹出右侧网页版。
 */
function workspaceInfo(ctx, options, sessionId) {
  const empty = { freechat: null, workspace: null, inFreechat: false }
  const registry = ctx.get('workspaceRegistry')
  if (!registry || typeof registry.list !== 'function') return empty
  let list
  try {
    list = registry.list()
  } catch {
    return empty
  }
  if (!Array.isArray(list)) list = []
  const target = normalizePath(options.freechatDir)
  const freechat =
    list.find((workspace) => String(workspace?.title || '').toLowerCase() === 'freechat') ||
    list.find((workspace) => normalizePath(workspace?.path) === target) ||
    null
  const current = sessionId
    ? list.find((workspace) => Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(sessionId)) || null
    : null
  const view = (workspace) =>
    workspace ? { workspaceId: workspace.id, title: workspace.title, path: workspace.path } : null
  return {
    freechat: view(freechat),
    workspace: view(current),
    inFreechat: Boolean(freechat && current && freechat.id === current.id),
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 路由                                                           */
/* ------------------------------------------------------------------ */

function createHandler(ctx, options, ledger, account) {
  async function buildState(sessionId) {
    const [accountView, today] = await Promise.all([account.read().catch((error) => ({ available: false, error: String(error?.message || error), links: { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK } })), ledger.today().catch((error) => ({ spend: 0, tokens: emptyTokens(), currency: options.pricing.currency, estimated: true, error: String(error?.message || error) }))])
    let session = null
    if (sessionId) session = await ledger.sessionCost(sessionId).catch(() => null)
    if (!session) {
      const latest = ledger.latestSession()
      if (latest) session = await ledger.sessionCost(latest.id).catch(() => null)
    }
    let workspace = null
    let freechat = null
    let inFreechat = false
    try {
      const info = workspaceInfo(ctx, options, sessionId)
      workspace = info.workspace
      freechat = info.freechat
      inFreechat = info.inFreechat
    } catch {
      /* workspace lookup must never block the balance */
    }
    return {
      ok: true,
      now: Date.now(),
      sessionId: sessionId || (session && session.sessionId) || null,
      account: accountView,
      links: accountView.links || { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK },
      today,
      session,
      workspace,
      freechat,
      inFreechat,
      pricing: options.pricing,
      chatUrl: options.chatUrl,
    }
  }

  return async function handle(req, res) {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      return send(res, 400, { ok: false, error: 'bad url' })
    }
    const path = url.pathname.slice(ROUTE.length) || '/'
    try {
      if (path === '/health') {
        return send(res, 200, { ok: true, route: ROUTE })
      }
      if (path === '/state') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
        const sessionId = url.searchParams.get('sessionId') || ''
        return send(res, 200, await buildState(sessionId))
      }
      if (path === '/freechat-info') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
        await mkdir(options.freechatDir, { recursive: true })
        return send(res, 200, {
          ok: true,
          freechat: { workspaceId: null, title: 'freechat', path: options.freechatDir },
        })
      }
      if (path === '/freechat') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' })
        const origin = req.headers.origin
        if (origin !== undefined) {
          let sameOrigin = false
          try {
            sameOrigin = new URL(origin).host === req.headers.host
          } catch {
            sameOrigin = false
          }
          if (!sameOrigin) return send(res, 403, { ok: false, error: 'cross-origin request refused' })
        }
        const workspace = await ensureFreechat(ctx, options)
        return send(res, 200, { ok: true, ...workspace, chatUrl: options.chatUrl })
      }
      return send(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      return send(res, 500, { ok: false, error: String(error?.message || error) })
    }
  }
}

export function apply(ctx, config) {
  const options = normalizeOptions(config)
  const ledger = createUsageLedger(ctx, options)
  const account = createAccountReader(ctx)
  ctx.on('session/event', (session, event) => {
    try {
      ledger.observe(session, event)
    } catch {
      /* usage observation must never break a session append */
    }
  })
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE,
        handler: createHandler(ctx, options, ledger, account),
      }),
    'account-freechat: routes',
  )
}
