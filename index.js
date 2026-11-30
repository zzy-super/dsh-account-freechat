/*
 * dsh-account-freechat — Host half.
 *
 * 1. 账户侧：通过 Harness 的 deepseekAccount 服务读取余额 / 赠金 / 充值链接。
 * 2. 用量侧：把会话日志里 assistant/message 的 token usage 按可配置单价折算成金额，
 *    分别给出「今日」和「当前对话」两个估算值。
 * 3. 完成提示侧：监听会话日志里的 turn/end，把「任务完成 / 失败 / 需要处理」
 *    排进一个小队列，客户端轮询 /notify 后在右下角弹提示并播放提示音。
 *
 * 客户端通过本插件注册的 /dsh-account-freechat/* 路由取数据，不直接触碰 Host 服务。
 * 所有金额都是估算值：DSH 的账户服务只暴露余额，不暴露逐日账单。
 */
export const name = 'dsh-account-freechat'
export const inject = ['webServer']

const ROUTE = '/dsh-account-freechat'
const TOP_UP_FALLBACK = 'https://platform.deepseek.com/top_up'
const USAGE_FALLBACK = 'https://platform.deepseek.com/usage'
const BALANCE_CACHE_MS = 60_000
const BASELINE_CACHE_MS = 60_000
// 完成提示：一条 turn/end 就是一封信，客户端按 cursor 增量取走；
// 队列只留最近 5 分钟、最多 60 条，避免长时间开着 DSH 时无限增长。
const NOTIFY_RETENTION_MS = 5 * 60_000
const NOTIFY_MAX = 60

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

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

// The page's active locale, reported on /state. This build exposes it to the
// page as globalThis.__DSH_LOCALE__, and there is no DSH_LOCALE env var, so
// without this the Platform always received zh-CN.
let pageLocale = ''

function clientMeta() {
  return {
    version: '2.0.0',
    locale: pageLocale || process.env.DSH_LOCALE || 'zh-CN',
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

const TURN_END_KINDS = new Set(['completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked'])
const DEFAULT_NOTIFY_REASONS = ['completed', 'error', 'blocked']

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * 完成提示的默认值。全部可以在 cordis.patch.yml 的 config.notifications 里覆盖：
 *
 *   notifications:
 *     enabled: true          # 关掉就完全不弹、不响
 *     toast: true            # 只留声音、不要小窗
 *     sound: true            # 只留小窗、不要声音
 *     volume: 0.7            # 0–1
 *     durationMs: 8000       # 小窗停留时间
 *     reasons: [completed, error, blocked]   # 哪些 turn/end 原因要提示
 *     includeSubagent: false # 子代理会话结束时是否也提示
 */
function normalizeNotifications(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const reasons = Array.isArray(source.reasons)
    ? source.reasons.map((kind) => String(kind)).filter((kind) => TURN_END_KINDS.has(kind))
    : []
  return {
    enabled: source.enabled !== false,
    toast: source.toast !== false,
    sound: source.sound !== false,
    volume: round(clampNumber(source.volume, 0, 1, 0.7), 2),
    durationMs: Math.round(clampNumber(source.durationMs, 2000, 60_000, 8000)),
    reasons: reasons.length > 0 ? reasons : [...DEFAULT_NOTIFY_REASONS],
    includeSubagent: source.includeSubagent === true,
  }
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
    notifications: normalizeNotifications(raw.notifications),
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
    // The losing side of the race must be cleared: it used to keep one live
    // 4 s handle per poll (per open tab, every 10 s) and delay shutdown.
    let deadline = 0
    try {
      await Promise.race([
        baseline(),
        new Promise((resolve) => { deadline = setTimeout(resolve, 4000) }),
      ])
    } catch {
      /* partial totals are still useful */
    } finally {
      clearTimeout(deadline)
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
/* 任务完成提示                                                        */
/* ------------------------------------------------------------------ */

/**
 * 从会话日志里读出「一次任务结束了」，而不是去猜 UI 状态。
 *
 * `turn/start` 记下开始时间，`step/start` 数步数，`turn/end` 带上
 * `reason.kind`（completed / error / blocked / aborted / max-tokens …）。
 * 只有配置里列出的原因才进队列：默认是完成、失败、被阻塞——用户正在等结果，
 * 失败同样要第一时间知道；自己点「停止」的 aborted 不提示。
 *
 * 标题用 `sessionTitle.get(session)` 同步折叠（日志已经在内存里，没有 IO）。
 * 子代理会话默认跳过，否则一次任务会连弹好几个小窗。
 */
function createNotifier(ctx, options) {
  const settings = options.notifications
  const queue = []
  /** @type {Map<string, {turn: number, startedAt: number, steps: number}>} */
  const turns = new Map()
  let cursor = 0

  function titleOf(session) {
    const service = ctx.get('sessionTitle')
    if (!service || typeof service.get !== 'function') return ''
    try {
      const snapshot = service.get(session)
      const title = snapshot && typeof snapshot.title === 'string' ? snapshot.title : ''
      return title
    } catch {
      return ''
    }
  }

  function trim(now) {
    // 保留窗口按「这条提示是什么时候排进来的」算，不按事件里的时间戳：
    // turn/end 的 time 可能因为时钟回拨、或补写的历史事件而远离当前时间。
    while (queue.length > 0 && (queue.length > NOTIFY_MAX || now - queue[0].pushedAt > NOTIFY_RETENTION_MS)) queue.shift()
  }

  function observe(session, event) {
    if (!settings.enabled || !event || typeof event !== 'object') return
    const id = session && session.id
    if (!id) return
    const time = Number(event.time)
    const at = Number.isFinite(time) ? time : Date.now()
    if (event.type === 'turn/start') {
      turns.set(id, { turn: num(event.data?.turn), startedAt: at, steps: 0 })
      return
    }
    if (event.type === 'step/start') {
      const state = turns.get(id)
      if (state) state.steps += 1
      return
    }
    if (event.type !== 'turn/end') return
    const state = turns.get(id)
    turns.delete(id)
    const kind = String(event.data?.reason?.kind || 'completed')
    if (!settings.reasons.includes(kind)) return
    const header = session.header || {}
    if (!settings.includeSubagent && (header.origin === 'subagent' || num(header.delegationDepth) > 0)) return
    cursor += 1
    queue.push({
      id: cursor,
      at,
      pushedAt: Date.now(),
      kind,
      sessionId: String(id),
      title: titleOf(session),
      turn: num(event.data?.turn),
      steps: state ? state.steps : 0,
      // 这次 turn 跑了多久（不是小窗停留时间——那个是 settings.durationMs）。
      elapsedMs: state && state.startedAt ? Math.max(0, at - state.startedAt) : null,
    })
    trim(Date.now())
  }

  function pending(since) {
    trim(Date.now())
    const list = []
    for (const entry of queue) {
      if (entry.id > since) list.push(entry)
    }
    return list
  }

  return {
    observe,
    pending,
    cursor: () => cursor,
    settings: () => ({ ...settings }),
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 路由                                                           */
/* ------------------------------------------------------------------ */

function createHandler(ctx, options, ledger, account, notifier) {
  async function buildState(sessionId) {
    const [accountView, today] = await Promise.all([account.read().catch((error) => ({ available: false, error: String(error?.message || error), links: { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK } })), ledger.today().catch((error) => ({ spend: 0, tokens: emptyTokens(), currency: options.pricing.currency, estimated: true, error: String(error?.message || error) }))])
    let session = null
    if (sessionId) session = await ledger.sessionCost(sessionId).catch(() => null)
    if (!session) {
      const latest = ledger.latestSession()
      if (latest) session = await ledger.sessionCost(latest.id).catch(() => null)
    }
    return {
      ok: true,
      now: Date.now(),
      sessionId: sessionId || (session && session.sessionId) || null,
      account: accountView,
      links: accountView.links || { topUpUrl: TOP_UP_FALLBACK, usageUrl: USAGE_FALLBACK },
      today,
      session,
      pricing: options.pricing,
    }
  }

  return async function handle(req, res) {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      return send(res, 400, { ok: false, error: 'bad url' })
    }
    // Balances, the masked account contact and session titles are user data, and
    // this route is reachable by any local process. Browsers send Sec-Fetch-Site
    // on their own requests; anything cross-site is not the DSH page.
    const site = String(req.headers['sec-fetch-site'] || '')
    const origin = String(req.headers.origin || '')
    const sameSite = site === '' || site === 'same-origin' || site === 'none'
    const originOk = origin === '' || (() => {
      try {
        const parsed = new URL(origin)
        const host = String(req.headers.host || '')
        return parsed.host === host
      } catch {
        return false
      }
    })()
    if (!sameSite || !originOk) {
      return send(res, 403, { ok: false, error: 'cross-site request rejected' })
    }
    const path = url.pathname.slice(ROUTE.length) || '/'
    try {
      if (path === '/health') {
        return send(res, 200, { ok: true, route: ROUTE })
      }
      if (path === '/state') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
        const lang = String(url.searchParams.get('locale') || '').toLowerCase()
        if (lang.startsWith('en')) pageLocale = 'en-US'
        else if (lang.startsWith('zh')) pageLocale = 'zh-CN'
        const sessionId = url.searchParams.get('sessionId') || ''
        return send(res, 200, await buildState(sessionId))
      }
      if (path === '/notify') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
        // since=latest（或缺失）表示「从现在开始」，用于刚打开页面时不重播历史提示。
        const raw = url.searchParams.get('since')
        const since = raw === null || raw === 'latest' || raw === '' ? null : Number(raw)
        return send(res, 200, {
          ok: true,
          now: Date.now(),
          cursor: notifier.cursor(),
          notifications: since !== null && Number.isFinite(since) ? notifier.pending(since) : [],
          settings: notifier.settings(),
        })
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
  const notifier = createNotifier(ctx, options)
  ctx.on('session/event', (session, event) => {
    try {
      ledger.observe(session, event)
    } catch {
      /* usage observation must never break a session append */
    }
    try {
      notifier.observe(session, event)
    } catch {
      /* a broken notification must never break a session append */
    }
  })
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE,
        handler: createHandler(ctx, options, ledger, account, notifier),
      }),
    'account-freechat: routes',
  )
}
