/**
 * Client half of `@local/dsh-cua-toggle`.
 *
 * Renders a compact on/off switch on the session-header utilities row, to the
 * LEFT of the folder button (session-folders uses order -20; we use -30). The
 * switch talks to the host through a local web route; all state lives on the
 * host, keyed by session id.
 *
 * Visual language mirrors @local/dsh-session-folders' header button: same
 * height (24px), same border/radius/font tokens, so it blends into the DSH
 * header instead of looking bolted on. Every colour is a --dsw-alias-* token,
 * which DSH flips with the light/dark theme.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-cua-toggle',
  factory(require) {
    'use strict'

    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')

    const NAME = 'cua-toggle'
    const SLOT = 'conversation.session.header.utilities'
    const ENTRY_ID = 'computer-use-toggle'
    const ATTR = 'data-dsh-cua-toggle'
    const CSS_TAG = '@local/dsh-cua-toggle/header.css'
    const NS = 'cua-toggle'
    const ROUTE = 'dsh-cua-toggle/state'
    const REFRESH_EVENT = 'dsh-cua-toggle:refresh'

    const zh = {
      on: 'Computer Use 已开启：本对话可免批准调用',
      off: 'Computer Use 自动批准已关闭：新调用仍会请求批准',
      hintOn: '已开启 — 本对话调用 Computer Use 不再弹出批准框。点击关闭。',
      hintOff: '自动批准已关闭 — 新的 Computer Use 批准框仍会弹出；原生已授权应用不受影响。点击开启。',
      loading: '正在同步 Computer Use 授权状态…',
      failed: '开关状态读取失败，将自动重试',
    }
    const en = {
      on: 'Computer Use on: this conversation runs without approval',
      off: 'Computer Use auto-approval off: new requests ask for approval',
      hintOn: 'On — this conversation runs Computer Use without an approval card. Click to turn off.',
      hintOff: 'Auto-approval is off — new Computer Use requests still ask; existing native grants are unchanged. Click to turn on.',
      loading: 'Synchronizing Computer Use permission state…',
      failed: 'Could not read switch state; retrying automatically',
    }

    const CSS = [
      '[' + ATTR + ']{flex:none;align-self:center;display:inline-flex}',
      '[' + ATTR + '] .dshCuaToggleButton{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);' +
        'border-radius:var(--dsw-radius-sm);height:24px;font-family:var(--dsw-font-family);' +
        'align-items:center;gap:6px;padding:3px 6px;display:inline-flex;background:0 0;' +
        'color:var(--dsw-alias-label-primary);font-size:11px;line-height:16px;cursor:pointer}',
      '[' + ATTR + '] .dshCuaToggleButton:hover:not(:disabled),[' + ATTR + '] .dshCuaToggleButton:focus-visible' +
        '{background:var(--dsw-alias-interactive-bg-hover)}',
      '[' + ATTR + '] .dshCuaToggleButton:focus-visible{outline:none}',
      '[' + ATTR + '] .dshCuaToggleButton:disabled{cursor:default;opacity:.55}',
      '[' + ATTR + '] .dshCuaToggleIcon{display:inline-flex;align-items:center;color:var(--dsw-alias-label-secondary)}',
      '[' + ATTR + '][data-state="on"] .dshCuaToggleIcon{color:var(--dsw-alias-brand-primary)}',
      '[' + ATTR + '] .dshCuaToggleTrack{position:relative;flex:none;width:22px;height:12px;' +
        'border-radius:6px;background:var(--dsw-alias-border-l2);transition:background .15s ease}',
      '[' + ATTR + '][data-state="on"] .dshCuaToggleTrack{background:var(--dsw-alias-brand-primary)}',
      '[' + ATTR + '] .dshCuaToggleKnob{position:absolute;top:2px;left:2px;width:8px;height:8px;' +
        'border-radius:50%;background:#fff;box-shadow:0 0 0 .5px var(--dsw-alias-border-l2);' +
        'transition:transform .15s ease,background .15s ease}',
      // on 态轨道用 brand-primary（深色主题下是浅色），旋钮改用 bg-base 反相，避免白底白旋钮糊成一团；
      // bg-base 与 brand-primary 在明暗主题下天然反相，两个主题都有清晰对比。
      '[' + ATTR + '][data-state="on"] .dshCuaToggleKnob{transform:translateX(10px);' +
        'background:var(--dsw-alias-bg-base)}',
    ].join('\n')

    const runtime = { ctx: undefined }

    function endpoint(withSession, sessionId) {
      const base = new URL(document.baseURI)
      base.search = ''
      base.hash = ''
      if (!base.pathname.endsWith('/')) base.pathname += '/'
      const url = new URL(ROUTE, base)
      if (withSession) url.searchParams.set('sessionId', sessionId || '')
      return url.href
    }

    async function readEnabled(sessionId) {
      const response = await fetch(endpoint(true, sessionId), {
        headers: { accept: 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
      })
      if (!response || !response.ok) throw new Error('read failed')
      const body = await response.json()
      return Boolean(body && body.enabled === true)
    }

    async function writeEnabled(sessionId, enabled) {
      const response = await fetch(endpoint(false, sessionId), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ sessionId, enabled }),
      })
      if (!response || !response.ok) throw new Error('write failed')
      const body = await response.json()
      return Boolean(body && body.enabled === true)
    }

    function MonitorIcon() {
      return React.createElement(
        'svg',
        { className: 'dshCuaToggleIcon', width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': 'true' },
        React.createElement('rect', { x: 1.6, y: 2.6, width: 12.8, height: 8.8, rx: 1.6 }),
        React.createElement('path', { d: 'M6 14h4M8 11.4V14' }),
      )
    }

    function CuaToggle(props) {
      const { sessionId, t } = props
      const [enabled, setEnabled] = React.useState(false)
      const [ready, setReady] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const [busy, setBusy] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        let sequence = 0
        setEnabled(false)
        setFailed(false)
        setReady(!sessionId)
        const refresh = async () => {
          if (!sessionId) return
          const current = ++sequence
          try {
            const value = await readEnabled(sessionId)
            if (!alive || current !== sequence) return
            setEnabled(value)
            setFailed(false)
          } catch {
            if (alive && current === sequence) setFailed(true)
          } finally {
            if (alive && current === sequence) setReady(true)
          }
        }
        const refreshVisible = () => {
          if (document.visibilityState !== 'hidden') void refresh()
        }
        void refresh()
        // Native DSH approval has no client event. Poll lightly while visible,
        // and refresh immediately after focus, visibility, or Host reconnection.
        const timer = window.setInterval(refreshVisible, 1000)
        window.addEventListener('focus', refreshVisible)
        window.addEventListener(REFRESH_EVENT, refreshVisible)
        document.addEventListener('visibilitychange', refreshVisible)
        return () => {
          alive = false
          window.clearInterval(timer)
          window.removeEventListener('focus', refreshVisible)
          window.removeEventListener(REFRESH_EVENT, refreshVisible)
          document.removeEventListener('visibilitychange', refreshVisible)
        }
      }, [sessionId])

      const onClick = async () => {
        if (busy || !sessionId) return
        const next = !enabled
        setBusy(true)
        setEnabled(next) // optimistic
        try {
          const confirmed = await writeEnabled(sessionId, next)
          setEnabled(confirmed)
        } catch (error) {
          setEnabled(!next)
          console.warn('[cua-toggle] write failed', error)
        } finally {
          setBusy(false)
        }
      }

      const state = enabled ? 'on' : 'off'
      const label = enabled ? t('on') : t('off')
      const hint = !ready ? t('loading') : failed ? t('failed') : (enabled ? t('hintOn') : t('hintOff'))

      return React.createElement(
        'span',
        { [ATTR]: '', 'data-state': state, 'data-ready': ready ? '1' : '0' },
        React.createElement(
          primitives.Tooltip,
          { portal: true, label: hint, side: 'bottom', delayMs: 300 },
          React.createElement(
            'button',
            {
              type: 'button',
              className: 'dshCuaToggleButton',
              disabled: busy || !sessionId,
              'aria-label': label,
              'aria-pressed': enabled ? 'true' : 'false',
              onClick,
            },
            React.createElement(MonitorIcon),
            React.createElement(
              'span',
              { className: 'dshCuaToggleTrack' },
              React.createElement('span', { className: 'dshCuaToggleKnob' }),
            ),
          ),
        ),
      )
    }

    function installStyle() {
      if (typeof document === 'undefined') return () => {}
      const selector = 'style[data-plugin-css=' + JSON.stringify(CSS_TAG) + ']'
      if (document.querySelector(selector) !== null) return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = '@local/dsh-cua-toggle'
      tag.dataset.pluginCss = CSS_TAG
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => {
        if (tag.parentNode !== null) tag.parentNode.removeChild(tag)
      }
    }

    const inject = ['slots', 'locale']

    function apply(ctx) {
      if (typeof document === 'undefined') return
      runtime.ctx = ctx
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'cua-toggle: dictionaries')
      ctx.effect(() => installStyle(), 'cua-toggle: header stylesheet')
      ctx.on('connection/reset', () => window.dispatchEvent(new Event(REFRESH_EVENT)))
      ctx.slots.inject(SLOT, () =>
        ctx.slots.register(
          { name: SLOT, id: ENTRY_ID, order: -30, locale: NS },
          CuaToggle,
        ),
      )
    }

    return {
      name: NAME,
      inject,
      apply,
      internals: { ATTR, CSS, ENTRY_ID, NS, ROUTE, SLOT, readEnabled, writeEnabled, runtime },
    }
  },
})
