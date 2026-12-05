// dsh-chameleon session-delete: CLIENT half.
//
// One shared delete dialog for every entry point:
//   - header danger button  (slot conversation.session.header.actions, order 40)
//   - sidebar session-row menu item (context-menu target family `session`)
// The dialog is a root-scoped `shell.overlay` occupant that reads one module
// store, so either entry point opens the same surface and a sidebar delete
// never switches the conversation. Confirming posts to the Host route
// /__chameleon/session/delete and reloads the page so the list is re-read.
//
// Locale: the zh/en/es copy lives in the dictionaries below and follows the
// browser language; it does not depend on the locale service, so the dialog
// also works in minimal compositions.
//
// Bundle format (client-modules protocol): classic script registering a lazy
// factory whose id equals the package name; the factory receives `require` and
// returns the plugin's exports (inject/apply). No JSX: plain
// React.createElement. Only host theme tokens (--dsw-alias-*) for surfaces.
window.__ModuleLoader__.load({
  id: '@huanlin/dsh-plugin-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    // --- copy (own dictionaries; follows the browser language) ---------------
    const EN = {
      'button.title': 'Delete session',
      'menu.delete': 'Delete session',
      'dialog.title': 'Delete session',
      'dialog.body': 'This permanently deletes the session and everything recorded in it: its log, its cached projections and its place in the workspace. It cannot be undone.',
      'dialog.running': 'This session is running. Deleting it stops the run first.',
      'dialog.ack': 'I understand the consequences',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Delete',
      'dialog.deleting': 'Deleting...',
      'error.failed': 'Delete failed',
      'error.transport': 'The Host does not answer the delete route. Restart the app after installing the plugin.',
    }
    const ES = {
      'button.title': 'Eliminar sesión',
      'menu.delete': 'Eliminar sesión',
      'dialog.title': 'Eliminar sesión',
      'dialog.body': 'Esto borra permanentemente la sesión y todo lo registrado en ella: su registro, sus proyecciones en caché y su lugar en el espacio de trabajo. No se puede deshacer.',
      'dialog.running': 'Esta sesión está en ejecución. Al eliminarla, primero se detendrá la ejecución.',
      'dialog.ack': 'Entiendo las consecuencias',
      'dialog.cancel': 'Cancelar',
      'dialog.confirm': 'Eliminar',
      'dialog.deleting': 'Eliminando...',
      'error.failed': 'No se pudo eliminar',
      'error.transport': 'El Host no responde a la ruta de borrado. Reinicia la aplicación tras instalar el plugin.',
    }
    const ZH = {
      'button.title': '删除会话',
      'menu.delete': '删除会话',
      'dialog.title': '删除会话',
      'dialog.body': '将永久删除该会话及其全部记录：会话日志、投影缓存与工作区位置。此操作不可恢复。',
      'dialog.running': '该会话正在运行，删除会先停止运行。',
      'dialog.ack': '我已了解后果',
      'dialog.cancel': '取消',
      'dialog.confirm': '删除',
      'dialog.deleting': '删除中...',
      'error.failed': '删除失败',
      'error.transport': 'Host 未响应删除路由，请在安装插件后重启应用。',
    }
    const DICTS = { en: EN, es: ES, zh: ZH }
    const language = () => {
      const raw = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en'
      const tag = String(raw).toLowerCase()
      if (tag.startsWith('zh')) return 'zh'
      if (tag.startsWith('es')) return 'es'
      return 'en'
    }
    let dict = DICTS[language()]
    const t = (key) => (dict && dict[key]) || EN[key] || key

    // --- dialog store --------------------------------------------------------
    const listeners = new Set()
    let dialog = null
    let clientCtx = null

    function publish() {
      for (const listener of [...listeners]) {
        try {
          listener(dialog)
        } catch {
          /* a crashed entry must not break the others */
        }
      }
    }

    function openDialog(payload) {
      dialog = { ...payload, token: `${Date.now()}:${payload.sessionId}` }
      publish()
    }

    function closeDialog() {
      dialog = null
      publish()
    }

    function useDialogState() {
      const [value, setValue] = useState(dialog)
      useEffect(() => {
        const listener = (next) => setValue(next)
        listeners.add(listener)
        listener(dialog)
        return () => {
          listeners.delete(listener)
        }
      }, [])
      return value
    }

    // --- host call -----------------------------------------------------------
    async function requestDelete(sessionId) {
      let response
      try {
        response = await fetch('/__chameleon/session/delete', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ sessionId }),
        })
      } catch {
        throw new Error(t('error.transport'))
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        /* non-JSON failure body */
      }
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error(payload && payload.error ? payload.error : `HTTP ${response.status}`)
      }
      return payload
    }

    // --- styles (host theme aliases, with system-color fallbacks) ------------
    const buttonStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 24,
      height: 24,
      padding: 0,
      border: 'none',
      borderRadius: 6,
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
      opacity: 0.72,
    }

    const backdropStyle = {
      position: 'fixed',
      inset: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 16,
      background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.5))',
      pointerEvents: 'auto',
      zIndex: 2147483000,
    }

    const cardStyle = {
      width: 'min(440px, 100%)',
      maxHeight: 'calc(100vh - 64px)',
      overflow: 'auto',
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
      padding: '20px 20px 16px',
      borderRadius: 12,
      background: 'var(--dsw-alias-bg-layer-2, Canvas)',
      color: 'var(--dsw-alias-label-primary, CanvasText)',
      border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.35))',
      boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
      outline: 'none',
    }

    const titleStyle = { margin: 0, fontSize: 16, fontWeight: 600 }
    const bodyStyle = {
      margin: 0,
      fontSize: 13,
      lineHeight: 1.5,
      color: 'var(--dsw-alias-label-secondary, CanvasText)',
    }
    const metaStyle = {
      margin: 0,
      fontSize: 12,
      color: 'var(--dsw-alias-label-tertiary, CanvasText)',
      wordBreak: 'break-all',
    }
    const warnStyle = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary, #c9631f)' }
    const errorStyle = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #d0453c)' }
    const ackStyle = { display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, cursor: 'pointer' }
    const actionsStyle = { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }

    const secondaryButton = {
      height: 30,
      padding: '0 14px',
      border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.45))',
      borderRadius: 8,
      background: 'transparent',
      color: 'inherit',
      fontSize: 13,
      cursor: 'pointer',
    }

    function dangerButton(active) {
      return {
        height: 30,
        padding: '0 14px',
        border: '1px solid transparent',
        borderRadius: 8,
        background: active
          ? 'var(--dsw-alias-state-error-primary, #d0453c)'
          : 'var(--dsw-alias-interactive-bg-hover-danger, rgba(208, 69, 60, 0.35))',
        color: '#fff',
        fontSize: 13,
        fontWeight: 500,
        cursor: active ? 'pointer' : 'not-allowed',
      }
    }

    // --- icons ---------------------------------------------------------------
    function TrashIcon() {
      return h('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      },
        h('path', { d: 'M2.75 4.25h10.5' }),
        h('path', { d: 'M6.25 4.25V3a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1.25' }),
        h('path', { d: 'M4.5 4.25l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1' }),
        h('path', { d: 'M6.75 6.75v4M9.25 6.75v4' }),
      )
    }

    // --- components ----------------------------------------------------------
    function HeaderButton(props) {
      const sessionId = props.sessionId
      const row = typeof props.useSessions === 'function'
        ? props.useSessions((state) => (state && state.byId ? state.byId[sessionId] : undefined))
        : undefined
      const title = row && (row.displayTitle || row.title)
      const running = !!(row && (row.running || row.status === 'running'))
      return h('button', {
        type: 'button',
        title: t('button.title'),
        'aria-label': t('button.title'),
        style: buttonStyle,
        onClick: () => openDialog({ sessionId, title, running }),
        onMouseEnter: (event) => {
          event.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16))'
        },
        onMouseLeave: (event) => {
          event.currentTarget.style.background = 'transparent'
        },
      }, h(TrashIcon))
    }

    function DialogHost() {
      const state = useDialogState()
      const [ack, setAck] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const cardRef = useRef(null)

      useEffect(() => {
        setAck(false)
        setBusy(false)
        setError(null)
      }, [state && state.token])

      useEffect(() => {
        if (!state) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) {
            event.stopPropagation()
            closeDialog()
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        const timer = setTimeout(() => {
          if (cardRef.current && cardRef.current.focus) cardRef.current.focus()
        }, 0)
        return () => {
          window.removeEventListener('keydown', onKeyDown, true)
          clearTimeout(timer)
        }
      }, [state && state.token, busy])

      if (!state) return null

      const confirm = async () => {
        if (!ack || busy) return
        setBusy(true)
        setError(null)
        try {
          await requestDelete(state.sessionId)
          try {
            if (clientCtx && clientCtx.sessions && typeof clientCtx.sessions.refresh === 'function') {
              await clientCtx.sessions.refresh()
            }
          } catch {
            /* the reload below re-reads the list anyway */
          }
          window.location.reload()
        } catch (failure) {
          setError(failure && failure.message ? failure.message : String(failure))
          setBusy(false)
        }
      }

      return h('div', {
        style: backdropStyle,
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !busy) closeDialog()
        },
      },
        h('div', {
          ref: cardRef,
          tabIndex: -1,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('dialog.title'),
          style: cardStyle,
        },
          h('h2', { style: titleStyle }, t('dialog.title')),
          h('p', { style: bodyStyle }, t('dialog.body')),
          state.title ? h('p', { style: metaStyle }, state.title) : null,
          h('p', { style: metaStyle }, state.sessionId),
          state.running ? h('p', { style: warnStyle }, t('dialog.running')) : null,
          error ? h('p', { style: errorStyle }, `${t('error.failed')}: ${error}`) : null,
          h('label', { style: ackStyle },
            h('input', {
              type: 'checkbox',
              checked: ack,
              disabled: busy,
              onChange: (event) => setAck(event.target.checked),
            }),
            h('span', null, t('dialog.ack'))),
          h('div', { style: actionsStyle },
            h('button', {
              type: 'button',
              style: secondaryButton,
              disabled: busy,
              onClick: () => closeDialog(),
            }, t('dialog.cancel')),
            h('button', {
              type: 'button',
              style: dangerButton(ack && !busy),
              disabled: !ack || busy,
              onClick: confirm,
            }, busy ? t('dialog.deleting') : t('dialog.confirm'))),
        ),
      )
    }

    // --- plugin --------------------------------------------------------------
    return {
      inject: ['slots', 'contextMenus'],
      apply(ctx) {
        clientCtx = ctx
        dict = DICTS[language()]

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-delete-dialog',
          order: 900,
        }, DialogHost))

        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'session-delete-header',
          order: 40,
        }, HeaderButton))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session.delete',
          target: 'session',
          order: 700,
          resolve(target) {
            const sessionId = target && target.sessionId
            if (!sessionId) return []
            return [{
              id: 'session-delete',
              label: t('menu.delete'),
              danger: true,
              separatorBefore: true,
              run: () => openDialog({ sessionId, title: target.displayTitle, running: false }),
            }]
          },
        }), 'session-delete: session row action')
      },
    }
  },
})
