/*
 * dsh-account-freechat — Client half.
 *
 * 在 conversation.composer.dock（输入框下方）显示：
 *   余额 / 今日消耗 / 本对话累计消耗  [充值] [新建]
 *
 * 「新建」/点侧栏 freechat 工作区会确保 ~/.dsh/freechat 工作区存在，打开/复用一个对话，
 * 并显示一个 frame-wide 的网页版浮层（shell.overlay）加载 https://chat.deepseek.com/。
 * Desktop 的浮层使用 Electron <webview>，不受 chat.deepseek.com 的 frame-ancestors 限制；
 * 它挂在 shell.overlay 上而不是会话右栏，所以切换会话时网页不会消失。
 * Web 版则退回系统浏览器新窗口。
 */
window.__ModuleLoader__.load({
  id: 'dsh-account-freechat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useRef = React.useRef

    const ROUTE = '/dsh-account-freechat'
    const CHAT_URL = 'https://chat.deepseek.com/'
    const TOP_UP_FALLBACK = 'https://platform.deepseek.com/top_up'
    const POLL_MS = 10_000

    const CSS = `
.dsaf-root{flex:0 0 auto;width:auto;max-width:100%;box-sizing:border-box;display:flex;justify-content:flex-end;margin-left:auto;padding:2px 0 0;font-size:12px;line-height:18px;font-family:inherit;}
.dsaf-card{flex:0 0 auto;width:auto;max-width:100%;box-sizing:border-box;display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;min-height:30px;padding:3px 6px 3px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);}
.dsaf-metrics{display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;min-width:0;}
.dsaf-metric{display:inline-flex;align-items:baseline;gap:4px;white-space:nowrap;}
.dsaf-label{color:var(--dsw-alias-label-secondary);}
.dsaf-value{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;font-weight:500;}
.dsaf-sep{display:inline-block;width:1px;height:12px;background:var(--dsw-alias-border-l2);}
.dsaf-actions{margin-left:auto;display:flex;align-items:center;flex-wrap:wrap;gap:6px;}
.dsaf-button{box-sizing:border-box;height:24px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:22px;cursor:pointer;white-space:nowrap;}
.dsaf-button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);}
.dsaf-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsaf-button:disabled{opacity:.55;cursor:default;}
.dsaf-primary{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);color:var(--dsw-alias-brand-primary);font-weight:500;}
.dsaf-note{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}
.dsaf-error{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-error-primary);}
@media (max-width:560px){.dsaf-sep{display:none}.dsaf-actions{width:100%;margin-left:0;justify-content:flex-end;}}
.dsaf-panel{position:fixed;top:48px;right:0;bottom:0;z-index:1000;display:none;flex-direction:column;width:clamp(340px,28vw,440px);min-width:340px;max-width:100vw;box-sizing:border-box;background:var(--dsw-alias-bg-base);border-left:.5px solid var(--dsw-alias-border-l1);box-shadow:-10px 0 28px rgba(0,0,0,.14);pointer-events:auto;color:var(--dsw-alias-label-primary);transition:width 160ms ease;}
.dsaf-panel.dsaf-collapsed{width:36px;min-width:36px;max-width:36px;box-shadow:-6px 0 16px rgba(0,0,0,.1);}
.dsaf-panel.dsaf-collapsed .dsaf-panel-header,.dsaf-panel.dsaf-collapsed .dsaf-panel-host{display:none;}
html.dsaf-panel-open #root{width:calc(100vw - clamp(340px,28vw,440px)) !important;max-width:calc(100vw - clamp(340px,28vw,440px)) !important;}
html.dsaf-panel-collapsed #root{width:calc(100vw - 36px) !important;max-width:calc(100vw - 36px) !important;}
html.dsaf-panel-open #root,html.dsaf-panel-collapsed #root{transition:width 160ms ease;}
html.dsaf-panel-open,html.dsaf-panel-collapsed,html.dsaf-panel-open body,html.dsaf-panel-collapsed body{overflow:hidden;}
.dsaf-panel-header{flex:none;display:flex;align-items:center;gap:8px;height:40px;padding:0 8px 0 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);}
.dsaf-panel-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary);flex:none;}
.dsaf-panel-title{font-size:12px;font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsaf-panel-hint{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}
.dsaf-panel-error{font-size:11px;color:var(--dsw-alias-state-error-primary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsaf-panel-actions{margin-left:auto;display:flex;align-items:center;gap:4px;flex:none;}
.dsaf-panel-button{width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;}
.dsaf-panel-button:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
.dsaf-panel-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsaf-panel-host{flex:1;min-height:0;display:flex;background:var(--dsw-alias-bg-base);}
.dsaf-webview{flex:1;width:100%;height:100%;border:0;display:flex;}
.dsaf-collapsed-launcher{flex:1;display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 0;border:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer;}
.dsaf-collapsed-launcher:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
.dsaf-collapsed-icon{font-size:14px;line-height:1;}
.dsaf-collapsed-text{writing-mode:vertical-rl;font-size:11px;letter-spacing:2px;}
@media (max-width:1400px){html.dsaf-panel-open #root,html.dsaf-panel-collapsed #root{width:100vw !important;max-width:100vw !important;}html.dsaf-panel-open .dsaf-panel,html.dsaf-panel-collapsed .dsaf-panel{top:48px;}}
@media (max-width:760px){.dsaf-panel{width:100vw;min-width:0;}}
`

    const zh = {
      balance: '余额',
      today: '今日',
      session: '本对话',
      topUp: '充值',
      newChat: '免费对话',
      opening: '打开中…',
      signedOut: '未登录',
      unavailable: '不可用',
      offline: '暂时读取失败',
      balanceTip: '账户余额',
      topUpTip: '打开 DeepSeek 开放平台充值',
      newTip: '在右侧打开网页版免费对话（必要时创建 freechat 工作区，不切换当前对话）',
      todayTip: '今日消耗：按 DeepSeek 官方峰谷 token 价估算',
      sessionTip: '本对话累计消耗：按 DeepSeek 官方峰谷 token 价估算',
      opened: '已打开免费对话',
      failed: '打开失败',
      tokens: 'tokens',
      steps: '步',
      recharge: '充值',
      bonus: '赠送',
      rechargeBalance: '充值余额',
      bonusBalance: '赠送余额',
      panelTitle: '免费对话',
      panelLoading: '加载中…',
      panelReload: '刷新',
      panelExternal: '在浏览器打开',
      panelClose: '关闭',
      panelCollapse: '收起',
      panelExpand: '展开',
      panelUnsupported: '当前环境不支持内嵌网页，请在浏览器打开',
      panelNoWorkspace: '未找到 freechat 工作区',
      panelLoadFailed: '网页加载失败，点刷新重试',
    }

    const en = {
      balance: 'Balance',
      today: 'Today',
      session: 'This chat',
      topUp: 'Top up',
      newChat: 'Free chat',
      opening: 'Opening…',
      signedOut: 'Signed out',
      unavailable: 'Unavailable',
      offline: 'Temporarily unavailable',
      balanceTip: 'Account balance',
      topUpTip: 'Open DeepSeek Platform to top up',
      newTip: 'Open the web chat in the right panel (creates the freechat workspace if needed; stays in this conversation)',
      todayTip: "Today's spend, estimated from official peak/idle token prices",
      sessionTip: 'Spend in this conversation, estimated from official peak/idle token prices',
      opened: 'Free chat opened',
      failed: 'Could not open',
      tokens: 'tokens',
      steps: 'steps',
      recharge: 'Topped up',
      bonus: 'Granted',
      rechargeBalance: 'Topped-up balance',
      bonusBalance: 'Granted balance',
      panelTitle: 'Free chat',
      panelLoading: 'Loading…',
      panelReload: 'Reload',
      panelExternal: 'Open in browser',
      panelClose: 'Close',
      panelCollapse: 'Collapse',
      panelExpand: 'Expand',
      panelUnsupported: 'This environment cannot embed the web page; open it in a browser',
      panelNoWorkspace: 'freechat workspace not found',
      panelLoadFailed: 'The page failed to load; reload to retry',
    }

    function money(value, currency) {
      const n = Number(value)
      if (value === null || value === undefined || !Number.isFinite(n)) return '—'
      const digits = Math.abs(n) > 0 && Math.abs(n) < 0.01 ? 4 : 2
      return (currency === 'USD' ? '$' : '¥') + n.toFixed(digits)
    }

    function tokenText(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '0'
      if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
      if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
      return String(Math.round(n))
    }

    function isDesktopShell() {
      try {
        const carrier = globalThis.dshDesktop
        return Boolean(carrier && carrier.protocolVersion === 1 && carrier.browser)
      } catch {
        return false
      }
    }

    /**
     * Electron 的默认 UA 带 Electron/ 与 DeepSeek Harness/ 标记，chat.deepseek.com
     * 会因此显示「使用环境异常」。webview 只在 attach 前读取 useragent 属性，所以
     * 在 document.createElement('webview') 返回时、任何插件把它挂到 DOM 之前就
     * 写入一个普通 Chrome UA。只影响 webview，卸载时恢复原函数。
     */
    function chromeUserAgent() {
      const raw = String((typeof navigator !== 'undefined' && navigator.userAgent) || '')
      const cleaned = raw
        .replace(/\sElectron\/[^\s]+/gi, '')
        .replace(/\sDeepSeek[^/]*\/[^\s]+/gi, '')
        .replace(/\sdsh[^/\s]*\/[^\s]+/gi, '')
        .replace(/\s@deepseek-ai\/[^\s]+/gi, '')
        .trim()
      if (/Chrome\/\d+/.test(cleaned)) return cleaned
      return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36'
    }

    function accountTip(account, t) {
      let tip = t('balanceTip')
      if (!account || !account.available) return tip
      if (!account.signedIn) return tip + ' · ' + t('signedOut')
      const parts = []
      for (const wallet of account.wallets || []) {
        parts.push(`${money(wallet.amount, wallet.currency)} ${t('rechargeBalance')}`)
      }
      for (const wallet of account.bonusWallets || []) {
        parts.push(`${money(wallet.amount, wallet.currency)} ${t('bonusBalance')}`)
      }
      if (parts.length > 0) tip += ' · ' + parts.join(' · ')
      if (account.contact) tip += ` · ${account.contact}`
      if (account.error) tip += ` · ${account.error}`
      return tip
    }

    let freechatInfoCache = { value: null, at: 0 }

    async function resolveFreechatInfo() {
      if (freechatInfoCache.value && Date.now() - freechatInfoCache.at < 60_000) return freechatInfoCache.value
      try {
        const response = await fetch(`${ROUTE}/freechat-info`, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
        if (!response.ok) return null
        const data = await response.json()
        const info = (data && data.freechat) || null
        freechatInfoCache = { value: info, at: Date.now() }
        return info
      } catch {
        return null
      }
    }

    // 网页版是一个 frame-wide 浮层（shell.overlay），不属于任何会话，
    // 所以在会话之间切换时不会消失；关闭只是 display:none，webview 仍然活着。
    const panelState = { open: false, loading: false, title: '', error: '', path: '', collapsed: false }
    const panelListeners = new Set()

    function emitPanel() {
      for (const listener of Array.from(panelListeners)) {
        try {
          listener()
        } catch {
          /* one listener must not break the others */
        }
      }
    }

    function patchPanel(patch) {
      Object.assign(panelState, patch)
      emitPanel()
    }

    function subscribePanel(listener) {
      panelListeners.add(listener)
      return () => panelListeners.delete(listener)
    }

    async function openFreechatPanel() {
      if (!isDesktopShell()) return false
      patchPanel({ open: true, error: '', collapsed: false })
      return true
    }

    // 如果以后还有 freechat 工作区，进入它的会话时自动弹出网页版。
    let lastAutoOpenedSession = ''


    function AccountBar(props, ctx, t) {
      const sessionId = props && props.sessionId ? props.sessionId : ''
      const [data, setData] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        let timer = 0

        async function fetchState() {
          const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
          const response = await fetch(`${ROUTE}/state${query}`, {
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return await response.json()
        }

        async function refresh() {
          try {
            const next = await fetchState()
            if (cancelled) return
            setData(next)
            setLoadError('')
          } catch (error) {
            if (!cancelled) setLoadError(String(error && error.message ? error.message : error))
          }
        }

        refresh()
        timer = window.setInterval(() => {
          if (!document.hidden) refresh()
        }, POLL_MS)
        const onVisibility = () => {
          if (!document.hidden) refresh()
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          cancelled = true
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [sessionId])

      useEffect(() => {
        if (!notice) return undefined
        const timer = window.setTimeout(() => setNotice(null), 6000)
        return () => window.clearTimeout(timer)
      }, [notice])

      // 进入 freechat 工作区的会话时，自动把网页版浮层拉出来。
      useEffect(() => {
        return () => {
          lastAutoOpenedSession = ''
        }
      }, [sessionId])

      useEffect(() => {
        if (!data || !sessionId) return undefined
        if (data.sessionId !== sessionId) return undefined
        if (!data.inFreechat) {
          lastAutoOpenedSession = ''
          return undefined
        }
        if (lastAutoOpenedSession === sessionId) return undefined
        lastAutoOpenedSession = sessionId
        let cancelled = false
        const timer = window.setTimeout(() => {
          if (!cancelled) openFreechatPanel()
        }, 300)
        return () => {
          cancelled = true
          window.clearTimeout(timer)
        }
      }, [data, sessionId])

      function openTopUp() {
        const url =
          (data && data.account && data.account.links && data.account.links.topUpUrl) ||
          (data && data.links && data.links.topUpUrl) ||
          TOP_UP_FALLBACK
        try {
          window.open(url, '_blank', 'noopener,noreferrer')
        } catch (error) {
          setNotice({ kind: 'error', text: String(error && error.message ? error.message : error) })
        }
      }

      async function newFreechat() {
        if (busy) return
        setBusy('freechat')
        setNotice(null)
        const desktop = isDesktopShell()
        const popup = desktop ? null : window.open('', '_blank')
        try {
          try {
            const response = await fetch(`${ROUTE}/freechat`, {
              method: 'POST',
              cache: 'no-store',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
            })
            const body = await response.json()
            if (!body || !body.ok) throw new Error((body && body.error) || `HTTP ${response.status}`)
            // 只确保 freechat 工作区存在；不切换当前对话。
            freechatInfoCache = {
              value: { workspaceId: body.workspaceId, title: body.title, path: body.path },
              at: Date.now(),
            }
          } catch (error) {
            setLoadError(String(error && error.message ? error.message : error))
          }

          let chatOpened = false
          let chatFailure = null
          if (desktop) {
            chatOpened = await openFreechatPanel()
          } else if (popup && !popup.closed) {
            popup.location.href = CHAT_URL
            chatOpened = true
          } else {
            const fallback = window.open(CHAT_URL, '_blank', 'noopener,noreferrer')
            chatOpened = Boolean(fallback)
            if (!chatOpened) chatFailure = 'popup blocked'
          }
          if (chatOpened) {
            setNotice({ kind: 'ok', text: t('opened') })
          } else {
            setNotice({ kind: 'error', text: t('failed') + (chatFailure ? ': ' + chatFailure : '') })
          }
        } catch (error) {
          if (popup && !popup.closed) popup.close()
          setNotice({ kind: 'error', text: t('failed') + ': ' + String(error && error.message ? error.message : error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      const account = data && data.account
      const today = data && data.today
      const session = data && data.session
      const signedIn = Boolean(account && account.signedIn)
      const balanceText = !data
        ? '…'
        : !account || !account.available
          ? t('unavailable')
          : !signedIn
            ? t('signedOut')
            : money(account.total, account.currency)
      const todayText = !data ? '…' : today ? money(today.spend, today.currency) : '—'
      const sessionText = !data ? '…' : session && session.found ? money(session.spend, session.currency) : '—'
      const todayTip = `${t('todayTip')}${today ? ' · ' + tokenText(today.tokens && today.tokens.total) + ' ' + t('tokens') : ''}`
      const sessionTip = `${t('sessionTip')}${session && session.found ? ' · ' + tokenText(session.tokens && session.tokens.total) + ' ' + t('tokens') + ' · ' + String(session.steps || 0) + ' ' + t('steps') : ''}`
      const status = notice || (loadError ? { kind: 'error', text: t('offline') + ': ' + loadError } : null)

      return h(
        'div',
        { className: 'dsaf-root', 'data-account-freechat': 'bar' },
        h(
          'div',
          { className: 'dsaf-card' },
          h(
            'div',
            { className: 'dsaf-metrics' },
            h(
              'span',
              { className: 'dsaf-metric', title: accountTip(account, t) },
              h('span', { className: 'dsaf-label' }, t('balance')),
              h('span', { className: 'dsaf-value' }, balanceText),
            ),
            h('span', { className: 'dsaf-sep', 'aria-hidden': 'true' }),
            h(
              'span',
              { className: 'dsaf-metric', title: todayTip },
              h('span', { className: 'dsaf-label' }, t('today')),
              h('span', { className: 'dsaf-value' }, todayText),
            ),
            h('span', { className: 'dsaf-sep', 'aria-hidden': 'true' }),
            h(
              'span',
              { className: 'dsaf-metric', title: sessionTip },
              h('span', { className: 'dsaf-label' }, t('session')),
              h('span', { className: 'dsaf-value' }, sessionText),
            ),
          ),
          h(
            'div',
            { className: 'dsaf-actions' },
            status
              ? h(
                  'span',
                  {
                    className: status.kind === 'error' ? 'dsaf-error' : 'dsaf-note',
                    title: status.text,
                    role: 'status',
                  },
                  status.text,
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-button',
                onClick: openTopUp,
                title: t('topUpTip'),
              },
              t('topUp'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-button dsaf-primary',
                onClick: newFreechat,
                disabled: busy === 'freechat',
                title: t('newTip'),
              },
              busy === 'freechat' ? t('opening') : t('newChat'),
            ),
          ),
        ),
      )
    }

    function FreechatPanel(ctx, t) {
      const [state, setState] = useState({ ...panelState })
      const panelRef = useRef(null)
      const hostRef = useRef(null)
      const viewRef = useRef(null)
      const cleanupRef = useRef(null)
      const disposed = useRef(false)
      const creating = useRef(false)

      useEffect(() => subscribePanel(() => setState({ ...panelState })), [])

      // 展开时给右侧预留一列（对话动态收窄），收起时只留 36px 竖条，
      // 对话自动补回空间。窄窗口（<1400px）退回浮层，避免挤坏侧栏。
      useEffect(() => {
        const root = document.documentElement
        const open = state.open && !state.collapsed
        const collapsed = state.open && state.collapsed
        root.classList.toggle('dsaf-panel-open', open)
        root.classList.toggle('dsaf-panel-collapsed', collapsed)
        return () => {
          root.classList.remove('dsaf-panel-open')
          root.classList.remove('dsaf-panel-collapsed')
        }
      }, [state.open, state.collapsed])

      // 展开时任何落在浮层外的点击（对话、侧栏、输入框）都自动收成右侧细条，
      // 这样网页不会一直挡着对话；点细条可以再展开。
      useEffect(() => {
        if (!state.open || state.collapsed) return undefined
        function onPointerDown(event) {
          const panel = panelRef.current
          if (panel && event.target && panel.contains(event.target)) return
          patchPanel({ collapsed: true })
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => document.removeEventListener('pointerdown', onPointerDown, true)
      }, [state.open, state.collapsed])

      useEffect(() => {
        return () => {
          disposed.current = true
          const cleanup = cleanupRef.current
          cleanupRef.current = null
          viewRef.current = null
          if (cleanup) cleanup()
        }
      }, [])

      async function ensureWebview() {
        if (viewRef.current || creating.current || disposed.current) return
        const carrier = globalThis.dshDesktop
        const bridge = carrier && carrier.protocolVersion === 1 ? carrier.browser : undefined
        if (!bridge) {
          patchPanel({ loading: false, error: t('panelUnsupported') })
          return
        }
        const host = hostRef.current
        if (!host) return
        creating.current = true
        patchPanel({ loading: true, error: '' })
        let lease = ''
        let offOpen = null
        try {
          const info = await resolveFreechatInfo()
          const path = (info && info.path) || panelState.path
          if (!path) throw new Error(t('panelNoWorkspace'))
          const reservation = await bridge.acquire(`cwd:${path}`)
          lease = reservation.lease
          if (disposed.current) {
            await bridge.release(lease).catch(() => {})
            return
          }
          const element = document.createElement('webview')
          element.className = 'dsaf-webview'
          element.setAttribute('name', reservation.lease)
          element.setAttribute('partition', reservation.partition)
          element.setAttribute('allowpopups', '')
          element.setAttribute('useragent', chromeUserAgent())
          element.setAttribute('src', `about:blank#${reservation.lease}`)
          if (typeof bridge.onOpenRequested === 'function') {
            offOpen = bridge.onOpenRequested(reservation.lease, (url) => {
              try {
                window.open(url, '_blank', 'noopener,noreferrer')
              } catch {
                /* ignore popup failures */
              }
            })
          }
          const onReady = () => {
            patchPanel({ loading: true })
            try {
              const loading = element.loadURL(CHAT_URL)
              if (loading && typeof loading.catch === 'function') {
                loading.catch((error) => patchPanel({ loading: false, error: String((error && error.message) || error) }))
              }
            } catch (error) {
              patchPanel({ loading: false, error: String((error && error.message) || error) })
            }
          }
          const onStop = () => patchPanel({ loading: false })
          const onTitle = (event) => patchPanel({ title: (event && event.title) || t('panelTitle') })
          const onFail = (event) => {
            if (event && event.isMainFrame && event.errorCode !== -3) {
              patchPanel({ loading: false, error: t('panelLoadFailed') })
            }
          }
          element.addEventListener('dom-ready', onReady, { once: true })
          element.addEventListener('did-stop-loading', onStop)
          element.addEventListener('page-title-updated', onTitle)
          element.addEventListener('did-fail-load', onFail)
          host.appendChild(element)
          viewRef.current = element
          cleanupRef.current = () => {
            if (typeof offOpen === 'function') offOpen()
            element.removeEventListener('did-stop-loading', onStop)
            element.removeEventListener('page-title-updated', onTitle)
            element.removeEventListener('did-fail-load', onFail)
            element.remove()
            bridge.release(lease).catch(() => {})
          }
        } catch (error) {
          if (lease) {
            try {
              await bridge.release(lease)
            } catch {
              /* ignore */
            }
          }
          patchPanel({ loading: false, error: String((error && error.message) || error) })
        } finally {
          creating.current = false
        }
      }

      useEffect(() => {
        if (state.open) ensureWebview()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [state.open])

      function reload() {
        const view = viewRef.current
        patchPanel({ loading: true, error: '' })
        if (!view) {
          ensureWebview()
          return
        }
        try {
          view.reload()
        } catch {
          try {
            view.loadURL(CHAT_URL)
          } catch {
            /* ignore */
          }
        }
      }

      function close() {
        patchPanel({ open: false })
      }

      function toggleCollapse() {
        patchPanel({ collapsed: !panelState.collapsed })
      }

      function external() {
        try {
          window.open(CHAT_URL, '_blank', 'noopener,noreferrer')
        } catch {
          /* ignore */
        }
      }

      const title = state.title || t('panelTitle')
      return h(
        'div',
        {
          ref: panelRef,
          className: 'dsaf-panel' + (state.collapsed ? ' dsaf-collapsed' : ''),
          style: { display: state.open ? 'flex' : 'none' },
          'data-account-freechat': 'panel',
        },
        h(
          'div',
          { className: 'dsaf-panel-header' },
          h('span', { className: 'dsaf-panel-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'dsaf-panel-title', title }, title),
          state.loading ? h('span', { className: 'dsaf-panel-hint' }, t('panelLoading')) : null,
          state.error ? h('span', { className: 'dsaf-panel-error', title: state.error }, state.error) : null,
          h(
            'div',
            { className: 'dsaf-panel-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-panel-button',
                onClick: toggleCollapse,
                title: t('panelCollapse'),
                'aria-label': t('panelCollapse'),
              },
              '»',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-panel-button',
                onClick: reload,
                title: t('panelReload'),
                'aria-label': t('panelReload'),
              },
              '↻',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-panel-button',
                onClick: external,
                title: t('panelExternal'),
                'aria-label': t('panelExternal'),
              },
              '↗',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-panel-button',
                onClick: close,
                title: t('panelClose'),
                'aria-label': t('panelClose'),
              },
              '✕',
            ),
          ),
        ),
        h('div', { className: 'dsaf-panel-host', ref: hostRef }),
        state.collapsed
          ? h(
              'button',
              {
                type: 'button',
                className: 'dsaf-collapsed-launcher',
                onClick: toggleCollapse,
                title: t('panelExpand'),
                'aria-label': t('panelExpand'),
              },
              h('span', { className: 'dsaf-collapsed-icon' }, '«'),
              h('span', { className: 'dsaf-collapsed-text' }, t('panelTitle')),
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-account-freechat'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => tag.remove()
        }, 'account-freechat: styles')

        ctx.effect(() => {
          const original = document.createElement
          const patched = function patchedCreateElement(name, options) {
            const element = original.call(document, name, options)
            try {
              if (String(name).toLowerCase() === 'webview') element.setAttribute('useragent', chromeUserAgent())
            } catch {
              /* a webview without the attribute still works */
            }
            return element
          }
          document.createElement = patched
          return () => {
            if (document.createElement === patched) document.createElement = original
          }
        }, 'account-freechat: webview ua')

        ctx.effect(
          () =>
            ctx.locale.register('accountFreechat', {
              zh,
              en,
            }),
          'account-freechat: copy',
        )

        // 侧栏工作区行没有可注册的 action slot；监听它稳定的 data-row-key，
        // 点到 freechat 工作区时顺手打开它的会话并把右侧网页版拉出来。
        ctx.effect(() => {
          function workspaceRowAt(event) {
            const target = event.target
            const direct = target && typeof target.closest === 'function' ? target.closest('[data-row-key^="workspace:"]') : null
            if (direct) return direct
            if (typeof document.elementsFromPoint === 'function') {
              for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
                const row = element && typeof element.closest === 'function' ? element.closest('[data-row-key^="workspace:"]') : null
                if (row) return row
              }
            }
            return null
          }

          function onWorkspaceRowClick(event) {
            const row = workspaceRowAt(event)
            if (event.defaultPrevented || event.button !== 0) return
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            const target = event.target
            if (!target || typeof target.closest !== 'function') return
            if (!row) return
            if (target.closest('button')) return
            const key = row.getAttribute('data-row-key') || ''
            if (!key.startsWith('workspace:')) return
            const workspaceId = key.slice('workspace:'.length)
            if (!workspaceId) return
            resolveFreechatInfo().then((info) => {
              const freechatId = info && info.workspaceId
              if (!freechatId || workspaceId !== freechatId) return
              const ui = ctx.get('uiWorkspace')
              if (!ui || typeof ui.openWorkspace !== 'function') return
              Promise.resolve(ui.openWorkspace(freechatId))
                .then(() => openFreechatPanel())
                .catch((error) => console.error('account-freechat: freechat workspace open failed', error))
            })
          }
          document.addEventListener('click', onWorkspaceRowClick, true)
          return () => document.removeEventListener('click', onWorkspaceRowClick, true)
        }, 'account-freechat: workspace click')


        const t = ctx.locale.bind('accountFreechat')
        const Bar = (props) => AccountBar(props, ctx, t)
        const Panel = () => FreechatPanel(ctx, t)

        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'account-freechat',
              order: 20,
              locale: 'accountFreechat',
            },
            Bar,
          ),
        )

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'account-freechat-panel',
              order: 60,
              locale: 'accountFreechat',
            },
            Panel,
          ),
        )
      },
    }
  },
})
