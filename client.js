/*
 * dsh-account-freechat — Client half.
 *
 * 在 conversation.composer.dock（输入框下方）显示：
 *   余额 / 今日消耗 / 本对话累计消耗  [充值]
 *
 * 任务结束时在右下角弹一张小卡片并播放提示音（提示队列在 Host 侧，
 * 客户端轮询 /notify 增量取走）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-account-freechat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect

    const ROUTE = '/dsh-account-freechat'
    const TOP_UP_FALLBACK = 'https://platform.deepseek.com/top_up'
    const POLL_MS = 10_000
    // 完成提示：可见时 2s 一次、隐藏时 15s 一次（浏览器本来就会把后台定时器
    // 压到 1 分钟，这里只是别让它更密）。切回页面/窗口时立刻补一次。
    const NOTIFY_POLL_MS = 2_000
    const NOTIFY_HIDDEN_POLL_MS = 15_000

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
.dsaf-button:hover{background:var(--dsw-alias-bg-layer-2);}
.dsaf-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsaf-sound{padding:0 7px;font-size:13px;line-height:1;}
.dsaf-sound[data-muted="true"]{opacity:.55;}
.dsaf-note{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}
.dsaf-error{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-error-primary);}
@media (max-width:560px){.dsaf-sep{display:none}.dsaf-actions{width:100%;margin-left:0;justify-content:flex-end;}}
/* 停在输入框卡片上方：右下角位置，但绝不压住发送按钮和 [充值]。
   悬在对话区右下角是安全的——那里只有可滚动的消息，没有可点控件。
   整叠 pointer-events:none，只有按钮可点，所以卡片不会吞掉下面消息区的点击。 */
.dsaf-toast-stack{position:fixed;right:16px;bottom:168px;z-index:1200;display:flex;flex-direction:column;align-items:flex-end;gap:8px;width:min(340px,calc(100vw - 32px));pointer-events:none;font-family:inherit;}
.dsaf-toast{pointer-events:none;position:relative;overflow:hidden;box-sizing:border-box;width:100%;display:flex;align-items:flex-start;gap:8px;padding:9px 8px 11px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-toast-bg,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-toast-label,var(--dsw-alias-label-primary));box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.16));animation:dsaf-toast-in 160ms ease-out;}
.dsaf-toast-icon{flex:none;width:18px;height:18px;margin-top:1px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;line-height:1;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 16%,transparent);color:var(--dsw-alias-state-success-primary);}
.dsaf-toast-warn .dsaf-toast-icon{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-error-primary)) 16%,transparent);color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-error-primary));}
.dsaf-toast-error .dsaf-toast-icon{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 16%,transparent);color:var(--dsw-alias-state-error-primary);}
.dsaf-toast-neutral .dsaf-toast-icon{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);}
.dsaf-toast-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;}
.dsaf-toast-title{font-size:13px;font-weight:600;line-height:18px;}
.dsaf-toast-session{font-size:12px;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsaf-toast-meta{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}
.dsaf-toast-error-text{font-size:11px;line-height:15px;color:var(--dsw-alias-state-error-primary);}
.dsaf-toast-actions{flex:none;display:flex;align-items:center;gap:2px;pointer-events:auto;}
.dsaf-toast-button{box-sizing:border-box;height:24px;padding:0 7px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:22px;cursor:pointer;white-space:nowrap;}
.dsaf-toast-button:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
.dsaf-toast-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsaf-toast-view{color:var(--dsw-alias-brand-primary);font-weight:500;}
.dsaf-toast-progress{position:absolute;left:0;bottom:0;height:2px;width:100%;transform-origin:left;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);animation-name:dsaf-toast-shrink;animation-timing-function:linear;animation-fill-mode:forwards;}
.dsaf-toast-warn .dsaf-toast-progress{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-error-primary)) 55%,transparent);}
.dsaf-toast-error .dsaf-toast-progress{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent);}
.dsaf-toast-neutral .dsaf-toast-progress{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 45%,transparent);}
.dsaf-toast-paused .dsaf-toast-progress{animation-play-state:paused;}
@keyframes dsaf-toast-in{from{opacity:0;transform:translateY(6px);}to{opacity:1;transform:none;}}
@keyframes dsaf-toast-shrink{from{transform:scaleX(1);}to{transform:scaleX(0);}}
@media (prefers-reduced-motion:reduce){.dsaf-toast{animation:none;}.dsaf-toast-progress{animation:none;background:transparent;}}
`

    const zh = {
      balance: '余额',
      today: '今日',
      session: '本对话',
      topUp: '充值',
      signedOut: '未登录',
      unavailable: '不可用',
      offline: '暂时读取失败',
      balanceTip: '账户余额',
      topUpTip: '打开 DeepSeek 开放平台充值',
      todayTip: '今日消耗：按 DeepSeek 官方峰谷 token 价估算',
      sessionTip: '本对话累计消耗：按 DeepSeek 官方峰谷 token 价估算',
      tokens: 'tokens',
      steps: '步',
      recharge: '充值',
      bonus: '赠送',
      rechargeBalance: '充值余额',
      bonusBalance: '赠送余额',
      notifyRegion: '任务通知',
      notifyDone: '任务完成',
      notifyFailed: '任务失败',
      notifyBlocked: '需要你处理',
      notifyAborted: '已中断',
      notifyInterrupted: '会话被中断',
      notifyMaxTokens: '达到输出上限',
      notifyEnded: '任务结束',
      notifyDuration: '用时',
      notifyView: '查看',
      notifyClose: '关闭',
      notifyOpenFailed: '打不开这个对话',
      muteSound: '关掉提示音',
      unmuteSound: '打开提示音',
      unitHour: '小时',
      unitMinute: '分',
      unitSecond: '秒',
    }

    const en = {
      balance: 'Balance',
      today: 'Today',
      session: 'This chat',
      topUp: 'Top up',
      signedOut: 'Signed out',
      unavailable: 'Unavailable',
      offline: 'Temporarily unavailable',
      balanceTip: 'Account balance',
      topUpTip: 'Open DeepSeek Platform to top up',
      todayTip: "Today's spend, estimated from official peak/idle token prices",
      sessionTip: 'Spend in this conversation, estimated from official peak/idle token prices',
      tokens: 'tokens',
      steps: 'steps',
      recharge: 'Topped up',
      bonus: 'Granted',
      rechargeBalance: 'Topped-up balance',
      bonusBalance: 'Granted balance',
      notifyRegion: 'Task notifications',
      notifyDone: 'Task finished',
      notifyFailed: 'Task failed',
      notifyBlocked: 'Needs your input',
      notifyAborted: 'Task interrupted',
      notifyInterrupted: 'Session interrupted',
      notifyMaxTokens: 'Output limit reached',
      notifyEnded: 'Task ended',
      notifyDuration: 'Took',
      notifyView: 'View',
      notifyClose: 'Dismiss',
      notifyOpenFailed: 'Could not open this conversation',
      muteSound: 'Turn the chime off',
      unmuteSound: 'Turn the chime on',
      unitHour: 'h',
      unitMinute: 'm',
      unitSecond: 's',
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

    function clamp(value, min, max) {
      const n = Number(value)
      if (!Number.isFinite(n)) return min
      return Math.min(max, Math.max(min, n))
    }

    /** 「2分13秒」/「2m13s」——用当前语言的单位拼，不依赖 Intl 的相对时间。 */
    function durationText(ms, t) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      if (!Number.isFinite(total) || total <= 0) return ''
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      let text = ''
      if (hours > 0) text += hours + t('unitHour')
      if (minutes > 0) text += minutes + t('unitMinute')
      if (hours === 0 && seconds > 0) text += seconds + t('unitSecond')
      return text === '' ? total + t('unitSecond') : text
    }

    function toastTitle(kind, t) {
      if (kind === 'error') return t('notifyFailed')
      if (kind === 'blocked') return t('notifyBlocked')
      if (kind === 'aborted') return t('notifyAborted')
      if (kind === 'max-tokens') return t('notifyMaxTokens')
      if (kind === 'interrupted') return t('notifyInterrupted')
      if (kind === 'completed') return t('notifyDone')
      return t('notifyEnded')
    }

    /**
     * 四档语气：完成=success，失败=error，需要处理/截断/中断=warn，被用户中止=neutral。
     * 图标、颜色、提示音都按这一档走，所以「需要你处理」不会再长得像「任务失败」。
     */
    function toastTone(kind) {
      if (kind === 'error') return 'error'
      if (kind === 'blocked' || kind === 'max-tokens' || kind === 'interrupted') return 'warn'
      if (kind === 'aborted') return 'neutral'
      if (kind === 'completed') return 'success'
      return 'neutral'
    }

    function toastGlyph(tone) {
      if (tone === 'error') return '!'
      if (tone === 'warn') return '?'
      if (tone === 'neutral') return '·'
      return '✓'
    }

    /* ---------------- 提示音：WebAudio 合成，不依赖音频文件 ---------------- */

    let audioContext = null

    function ensureAudio() {
      if (audioContext) return audioContext
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext
      if (typeof Ctor !== 'function') return null
      try {
        audioContext = new Ctor()
      } catch {
        audioContext = null
      }
      return audioContext
    }

    /**
     * 浏览器要求音频上下文在用户手势之后才能出声；Desktop 的 Electron 默认
     * 就是 no-user-gesture-required。这里两手准备：首次点击/按键时解锁，
     * 播放前再 resume 一次，失败就静默跳过（绝不让提示音影响界面）。
     */
    function unlockAudio() {
      const context = ensureAudio()
      if (!context || typeof context.resume !== 'function') return
      if (context.state !== 'suspended') return
      try {
        const resumed = context.resume()
        if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
      } catch {
        /* 没有解锁成功就当作静音 */
      }
    }

    /** 语气决定音阶：完成上行两音，失败/需要处理下行小三度，中性只给一个短音。 */
    function chimeNotes(tone) {
      if (tone === 'error' || tone === 'warn') return [392.0, 311.13]
      if (tone === 'neutral') return [440.0]
      return [659.25, 987.77]
    }

    function playChime(settings, kind) {
      if (!settings || settings.sound === false) return
      const context = ensureAudio()
      if (!context) return
      unlockAudio()
      const volume = clamp(settings.volume, 0, 1)
      if (volume <= 0) return
      const notes = chimeNotes(toastTone(kind))
      const now = context.currentTime + 0.02
      for (let index = 0; index < notes.length; index += 1) {
        const start = now + index * 0.13
        try {
          const oscillator = context.createOscillator()
          const gain = context.createGain()
          oscillator.type = 'sine'
          oscillator.frequency.setValueAtTime(notes[index], start)
          gain.gain.setValueAtTime(0.0001, start)
          gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume * 0.32), start + 0.012)
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42)
          oscillator.connect(gain)
          gain.connect(context.destination)
          oscillator.start(start)
          oscillator.stop(start + 0.36)
        } catch {
          /* 音频节点创建失败时静默 */
        }
      }
    }

    function disposeAudio() {
      const context = audioContext
      audioContext = null
      if (!context || typeof context.close !== 'function') return
      try {
        const closed = context.close()
        if (closed && typeof closed.catch === 'function') closed.catch(() => {})
      } catch {
        /* 已经关了 */
      }
    }

    /* ---------------- 右下角提示：队列 + 订阅 ---------------- */

    const TOAST_DEFAULTS = { enabled: true, toast: true, sound: true, volume: 0.7, durationMs: 8000 }
    const TOAST_LIMIT = 3
    const SOUND_PREF_KEY = 'dsh-account-freechat:sound'
    const toastState = { items: [], settings: { ...TOAST_DEFAULTS } }
    const toastListeners = new Set()
    const toastTimers = new Map()
    let notifyCursor = null

    function emitToasts() {
      for (const listener of Array.from(toastListeners)) {
        try {
          listener()
        } catch {
          /* one listener must not break the others */
        }
      }
    }

    function subscribeToasts(listener) {
      toastListeners.add(listener)
      return () => {
        toastListeners.delete(listener)
      }
    }

    /** 静音开关放在浏览器本地：改它不用改 profile、不用重启。 */
    function soundMuted() {
      try {
        return window.localStorage.getItem(SOUND_PREF_KEY) === 'off'
      } catch {
        return false
      }
    }

    function setSoundMuted(muted) {
      try {
        window.localStorage.setItem(SOUND_PREF_KEY, muted ? 'off' : 'on')
      } catch {
        /* 存不了也不影响本次会话 */
      }
    }

    function clearToastTimer(key) {
      const timer = toastTimers.get(key)
      if (timer === undefined) return
      window.clearTimeout(timer)
      toastTimers.delete(key)
    }

    function toastByKey(key) {
      return toastState.items.find((item) => item.key === key) || null
    }

    /**
     * 只有「用户看得见」的时候才计时：最小化、被遮挡、或切到别的窗口（仍然可见但没焦点）
     * 时到达的卡片不会在背后悄悄到期，回来后还能看到它。
     * 每次 arm 都推进 armSeq，让进度条重新挂载、从头跑一遍，和计时器保持一致。
     */
    function armToast(key) {
      clearToastTimer(key)
      const item = toastByKey(key)
      if (!item || item.paused || document.hidden || !pageFocused()) return
      const hold = Math.max(2000, Number(toastState.settings.durationMs) || 8000)
      item.holdMs = hold
      item.armSeq = (item.armSeq || 0) + 1
      toastTimers.set(key, window.setTimeout(() => dismissToast(key), hold))
    }

    function pageFocused() {
      try {
        return document.hasFocus()
      } catch {
        return true
      }
    }

    function armPendingToasts() {
      if (document.hidden) return
      let armed = 0
      for (const item of toastState.items) {
        if (item.paused || toastTimers.has(item.key)) continue
        armToast(item.key)
        if (toastTimers.has(item.key)) armed += 1
      }
      if (armed > 0) emitToasts()
    }

    function haltToasts() {
      for (const key of Array.from(toastTimers.keys())) clearToastTimer(key)
    }

    function setToastPaused(key, paused) {
      const item = toastByKey(key)
      if (!item || item.paused === paused) return
      item.paused = paused
      if (paused) clearToastTimer(key)
      else armToast(key)
      emitToasts()
    }

    function dismissToast(key) {
      clearToastTimer(key)
      if (!toastState.items.some((item) => item.key === key)) return
      toastState.items = toastState.items.filter((item) => item.key !== key)
      emitToasts()
    }

    function dismissAllToasts() {
      for (const key of Array.from(toastTimers.keys())) clearToastTimer(key)
      if (toastState.items.length === 0) return
      toastState.items = []
      emitToasts()
    }

    function pushToast(notification) {
      const settings = toastState.settings
      if (!settings.enabled || !settings.toast) return
      // 注意：notification.elapsedMs 是这次 turn 跑了多久；
      // settings.durationMs 是卡片停留多久，两个别搞混。
      const rawElapsed = Number(notification.elapsedMs)
      const rawAt = Number(notification.at)
      const item = {
        key: String(notification.id) + ':' + String(notification.sessionId || ''),
        kind: String(notification.kind || 'completed'),
        sessionId: String(notification.sessionId || ''),
        title: typeof notification.title === 'string' ? notification.title : '',
        steps: Number(notification.steps) || 0,
        elapsedMs: notification.elapsedMs !== null && Number.isFinite(rawElapsed) ? rawElapsed : null,
        at: Number.isFinite(rawAt) ? rawAt : Date.now(),
        paused: false,
        error: '',
        holdMs: null,
        armSeq: 0,
      }
      toastState.items = [...toastState.items.filter((existing) => existing.key !== item.key), item].slice(-TOAST_LIMIT)
      armToast(item.key)
      emitToasts()
    }

    async function fetchNotifications() {
      const since = notifyCursor === null ? 'latest' : String(notifyCursor)
      // 挂死的请求不能让轮询永远停在 inflight 上，8 秒就放弃这一次。
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const timer = controller ? window.setTimeout(() => controller.abort(), 8000) : 0
      try {
        const response = await fetch(`${ROUTE}/notify?since=${since}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          signal: controller ? controller.signal : undefined,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json()
      } finally {
        if (timer) window.clearTimeout(timer)
      }
    }

    function applyNotifications(data) {
      if (!data || data.ok !== true) return
      if (typeof data.cursor === 'number') notifyCursor = data.cursor
      if (data.settings && typeof data.settings === 'object') {
        toastState.settings = { ...TOAST_DEFAULTS, ...data.settings }
      }
      const list = Array.isArray(data.notifications) ? data.notifications : []
      if (list.length === 0) return
      for (const notification of list) pushToast(notification)
      if (!soundMuted()) playChime(toastState.settings, String(list[list.length - 1].kind || 'completed'))
    }

    /** 打开成功的对话框才关卡片；打不开就留在原地说明原因，而不是点了没反应。 */
    function openToastSession(ctx, item, t) {
      const ui = ctx.get('uiWorkspace')
      const fail = (detail) => {
        const target = toastByKey(item.key)
        if (!target) return
        target.error = t('notifyOpenFailed')
        armToast(target.key)
        emitToasts()
        if (detail) console.error('account-freechat: opening the finished session failed', detail)
      }
      if (!ui || typeof ui.openSession !== 'function') {
        fail(null)
        return
      }
      try {
        ui.openSession(item.sessionId)
        dismissToast(item.key)
      } catch (error) {
        fail(error)
      }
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

    function AccountBar(props, ctx, t) {
      const sessionId = props && props.sessionId ? props.sessionId : ''
      const [data, setData] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [notice, setNotice] = useState(null)
      const [muted, setMuted] = useState(() => soundMuted())

      useEffect(() => {
        let cancelled = false
        let timer = 0

        function activeLocale() {
          try {
            const snap = ctx.locale && ctx.locale.getSnapshot ? ctx.locale.getSnapshot() : null
            const active = snap && (snap.active || snap.locale)
            if (active) return String(active)
          } catch {
            /* fall through to the page default */
          }
          return (typeof window !== 'undefined' && window.__DSH_LOCALE__) || 'zh'
        }

        async function fetchState() {
          // The host cannot read the page locale (DSH_LOCALE is not an env var in
          // this build), so the page reports it: profile/notification text then
          // follows the UI instead of always being Chinese.
          const params = new URLSearchParams()
          if (sessionId) params.set('sessionId', sessionId)
          params.set('locale', activeLocale())
          const query = '?' + params.toString()
          // The host path can take up to 4 s; without a deadline one stalled
          // response pins the bar at "..." and the 10 s poll stacks more calls.
          const response = await fetch(`${ROUTE}/state${query}`, {
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(8000),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return await response.json()
        }

        let refreshing = false
        async function refresh() {
          if (refreshing) return
          refreshing = true
          try {
            const next = await fetchState()
            if (cancelled) return
            setData(next)
            setLoadError('')
          } catch (error) {
            if (!cancelled) setLoadError(String(error && error.message ? error.message : error))
          } finally {
            refreshing = false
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
            // 提示音开关：写 localStorage，不用改 profile 也不用重启。
            h(
              'button',
              {
                type: 'button',
                className: 'dsaf-button dsaf-sound',
                onClick: () => {
                  const next = !soundMuted()
                  setSoundMuted(next)
                  setMuted(next)
                },
                title: muted ? t('unmuteSound') : t('muteSound'),
                'aria-label': muted ? t('unmuteSound') : t('muteSound'),
                'aria-pressed': muted ? 'true' : 'false',
                'data-muted': muted ? 'true' : 'false',
              },
              muted ? '🔕' : '🔔',
            ),
          ),
        ),
      )
    }

    function ToastHost(ctx, t) {
      const [state, setState] = useState({ items: toastState.items, settings: toastState.settings })

      useEffect(
        () =>
          subscribeToasts(() => {
            setState({ items: toastState.items, settings: toastState.settings })
          }),
        [],
      )

      // 轮询 Host 的完成队列；隐藏时降频，切回来立刻补一次。
      useEffect(() => {
        let cancelled = false
        let inflight = false
        let timer = 0

        async function tick() {
          if (cancelled) return
          let wait = document.hidden ? NOTIFY_HIDDEN_POLL_MS : NOTIFY_POLL_MS
          if (!inflight) {
            inflight = true
            try {
              const data = await fetchNotifications()
              if (!cancelled) applyNotifications(data)
            } catch {
              // Host 还没起来或路由没注册：放慢重试，别刷屏。
              wait = NOTIFY_HIDDEN_POLL_MS
            } finally {
              inflight = false
            }
          }
          if (cancelled) return
          window.clearTimeout(timer)
          timer = window.setTimeout(tick, wait)
        }

        function wake() {
          if (document.hidden) return
          armPendingToasts()
          window.clearTimeout(timer)
          tick()
        }

        // 离开窗口时停表，回来时重新给留在屏幕上的卡片计时——不会在背后悄悄过期。
        // 注意「切到别的应用」不算 document.hidden（窗口仍然可见），所以还要看焦点。
        function onVisibility() {
          if (document.hidden) haltToasts()
          else wake()
        }
        function onBlur() {
          haltToasts()
        }

        tick()
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('focus', wake)
        window.addEventListener('blur', onBlur)
        return () => {
          cancelled = true
          window.clearTimeout(timer)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('focus', wake)
          window.removeEventListener('blur', onBlur)
        }
      }, [])

      const items = state.items
      const hold = Math.max(2000, Number(state.settings.durationMs) || 8000)
      // 容器常驻（不在有卡片时才出现）：aria-live 区域必须先存在，
      // 后来插入的内容才会被读屏播报。
      return h(
        'div',
        {
          className: 'dsaf-toast-stack',
          'data-account-freechat': 'toasts',
          role: 'region',
          'aria-live': 'polite',
          'aria-label': t('notifyRegion'),
        },
        items.map((item) => {
          const tone = toastTone(item.kind)
          const elapsed = durationText(item.elapsedMs, t)
          const meta = []
          // 离开很久才回来的卡片带上完成时刻：别把一小时前的「任务完成」当成刚刚。
          if (Number.isFinite(item.at) && Date.now() - item.at > 120_000) {
            try {
              meta.push(new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
            } catch {
              /* 时间格式化失败就不显示 */
            }
          }
          if (elapsed) meta.push(t('notifyDuration') + ' ' + elapsed)
          if (item.steps > 0) meta.push(item.steps + ' ' + t('steps'))
          const canOpen = Boolean(item.sessionId) && Boolean(ctx.get('uiWorkspace'))
          const toneClass = tone === 'success' ? '' : ' dsaf-toast-' + tone
          return h(
            'div',
            {
              key: item.key,
              className: 'dsaf-toast' + toneClass + (item.paused ? ' dsaf-toast-paused' : ''),
              'data-kind': item.kind,
              onFocusCapture: () => setToastPaused(item.key, true),
              onBlurCapture: () => setToastPaused(item.key, false),
            },
            h('span', { className: 'dsaf-toast-icon', 'aria-hidden': 'true' }, toastGlyph(tone)),
            h(
              'div',
              { className: 'dsaf-toast-body' },
              h('div', { className: 'dsaf-toast-title' }, toastTitle(item.kind, t)),
              item.title ? h('div', { className: 'dsaf-toast-session', title: item.title }, item.title) : null,
              item.error
                ? h('div', { className: 'dsaf-toast-error-text' }, item.error)
                : meta.length > 0
                  ? h('div', { className: 'dsaf-toast-meta' }, meta.join(' · '))
                  : null,
            ),
            h(
              'div',
              {
                className: 'dsaf-toast-actions',
                onPointerEnter: () => setToastPaused(item.key, true),
                onPointerLeave: () => setToastPaused(item.key, false),
              },
              canOpen
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsaf-toast-button dsaf-toast-view',
                      onClick: () => openToastSession(ctx, item, t),
                      title: t('notifyView'),
                    },
                    t('notifyView'),
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsaf-toast-button',
                  onClick: () => dismissToast(item.key),
                  title: t('notifyClose'),
                  'aria-label': t('notifyClose'),
                },
                '✕',
              ),
            ),
            // key=armSeq：每次重新计时都换 key 重新挂载，进度条从头跑，和计时器对得上。
            h('div', {
              key: 'p' + (item.armSeq || 0),
              className: 'dsaf-toast-progress',
              style: { animationDuration: Math.max(2000, Number(item.holdMs) || hold) + 'ms' },
            }),
          )
        }),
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

        ctx.effect(
          () =>
            ctx.locale.register('accountFreechat', {
              zh,
              en,
            }),
          'account-freechat: copy',
        )

        const t = ctx.locale.bind('accountFreechat')
        const Bar = (props) => AccountBar(props, ctx, t)
        const Toasts = () => ToastHost(ctx, t)

        // 提示音需要一个用户手势才能解锁（浏览器的自动播放策略）；
        // 首次点击/按键时顺手把 AudioContext 拉起来，插件卸载时关掉。
        ctx.effect(() => {
          const unlock = () => unlockAudio()
          document.addEventListener('pointerdown', unlock, true)
          document.addEventListener('keydown', unlock, true)
          return () => {
            document.removeEventListener('pointerdown', unlock, true)
            document.removeEventListener('keydown', unlock, true)
            dismissAllToasts()
            disposeAudio()
          }
        }, 'account-freechat: notification sound')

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

        // 右下角完成提示。挂在 shell.overlay 上，只占右下角一小块，
        // pointer-events 只落在卡片上。
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'account-freechat-toast',
              order: 40,
              locale: 'accountFreechat',
            },
            Toasts,
          ),
        )
      },
    }
  },
})
