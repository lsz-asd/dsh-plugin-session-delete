// dsh-chameleon workbench-session-delete: delete-session capability (Host half).
//
// Deletes one session end-to-end on the host:
//   GET  /__chameleon/session/ping    liveness probe for the installed plugin
//   POST /__chameleon/session/delete  {"sessionId": "..."} removes one session
//   workbench_session_delete          model tool with the same operation
//
// Deletion steps, kept consistent with the LIVE services of dsh 0.2.2 so the
// in-memory state and the on-disk units stay in sync (no "resurrected"
// session after the next periodic flush):
//   1. stop the Agent that owns the session (cancel + bounded idle wait);
//   2. flush a live session so disposal has no pending writes;
//   3. detach it from the in-memory SessionStore entry;
//   4. remove the persisted log dir  ~/.dsh/sessions/<slug>/<id>/  for both id
//      spellings (raw uuid and `session-` prefixed);
//   5. drop the projection-cache row (storageDomain 'session_projcache',
//      table 'sessions');
//   6. only after the log is confirmed gone, remove the workspace accounting
//      (domain 'workspace': sessionIds arrays + global archived/pinned sets).
//
// ESM module format (cordis bundle rule): named exports apply/inject/name.
// All registrations belong to the plugin fiber (ctx.effect / disposers).
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { defineTool } from '@deepseek-ai/dsh-tools'

const name = 'chameleon-session-delete'
// Only `tools` is a hard dependency; webServer is optional (see apply).
const inject = ['tools']

const ROUTE_PING = '/__chameleon/session/ping'
const ROUTE_DELETE = '/__chameleon/session/delete'
const SESSION_ID_RE = /^(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class DeleteError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// --- helpers ----------------------------------------------------------------

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function sessionsRoot() {
  return path.join(dshHome(), 'sessions')
}

// Session ids may appear in two spellings in different stores: the raw id
// (`<uuid>`) and the prefixed form (`session-<uuid>`). Return every unique
// spelling that should be cleaned up.
function idVariants(sessionId) {
  const set = new Set([sessionId])
  if (sessionId.startsWith('session-')) set.add(sessionId.slice('session-'.length))
  else set.add(`session-${sessionId}`)
  return [...set]
}

// Locate ~/.dsh/sessions/<slug>/<sessionId>/ by scanning every slug dir, so the
// workspace-path encoding never has to be re-derived here.
function findSessionDirs(sessionId) {
  let entries
  try {
    entries = fs.readdirSync(sessionsRoot(), { withFileTypes: true })
  } catch {
    return []
  }
  const variants = idVariants(sessionId)
  const found = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    for (const variant of variants) {
      const candidate = path.join(sessionsRoot(), entry.name, variant)
      try {
        if (fs.statSync(candidate).isDirectory() && !found.includes(candidate)) found.push(candidate)
      } catch {
        /* keep scanning */
      }
    }
  }
  return found
}

function removeSessionDirs(sessionId) {
  let removed = false
  for (const dir of findSessionDirs(sessionId)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      removed = true
    } catch {
      /* reported by the caller through findSessionDirs */
    }
  }
  return removed
}

// Read a Host service without making it a hard dependency of the plugin.
function service(ctx, key) {
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(key)
      if (value !== undefined) return value
    }
  } catch {
    /* not available in this composition */
  }
  try {
    return ctx[key]
  } catch {
    return undefined
  }
}

// --- live host state ----------------------------------------------------------

async function stopAgent(ctx, sessionId) {
  const agents = service(ctx, 'agents')
  if (!agents || typeof agents.get !== 'function') return false
  let stopped = false
  for (const variant of idVariants(sessionId)) {
    const agent = agents.get(variant)
    if (!agent) continue
    if (typeof agent.cancel === 'function') {
      try {
        agent.cancel({ kind: 'user' })
        stopped = true
      } catch {
        /* agent may already be settling */
      }
    }
    if (typeof agent.whenIdle === 'function') {
      try {
        await Promise.race([agent.whenIdle(), delay(15000)])
      } catch {
        /* proceed with deletion anyway */
      }
    }
  }
  return stopped
}

async function flushSession(ctx, sessionId) {
  const sessions = service(ctx, 'sessions')
  if (!sessions || typeof sessions.get !== 'function') return false
  let flushed = false
  for (const variant of idVariants(sessionId)) {
    const session = sessions.get(variant)
    if (!session) continue
    if (typeof sessions.flush === 'function') {
      try {
        await sessions.flush(session)
        flushed = true
      } catch {
        /* ignore: deletion removes the log anyway */
      }
    }
  }
  return flushed
}

function hasLiveSession(ctx, sessionId) {
  const sessions = service(ctx, 'sessions')
  if (!sessions || typeof sessions.get !== 'function') return false
  for (const variant of idVariants(sessionId)) {
    try {
      if (sessions.get(variant)) return true
    } catch {
      /* treat an unreadable store as not live */
    }
  }
  return false
}

// dsh 0.2.2 has no public removal for a session this plugin does not own: the
// store and its detach path are TypeScript-private members. They are ordinary
// properties at runtime, which is how the store is asked to drop the entry
// (equivalent to the shipped dispose path). Returns false when not live.
function detachSession(ctx, sessionId) {
  const sessions = service(ctx, 'sessions')
  if (!sessions) return false
  const store = sessions.store
  if (!store || typeof store.get !== 'function') return false
  let detached = false
  for (const variant of idVariants(sessionId)) {
    let entry
    try {
      entry = store.get(variant)
    } catch {
      continue
    }
    if (!entry) continue
    try {
      if (typeof sessions.detachEntered === 'function') {
        sessions.detachEntered(entry)
        detached = true
      } else if (typeof store.delete === 'function') {
        store.delete(variant)
        detached = true
      }
    } catch {
      /* keep trying the other spelling */
    }
  }
  return detached
}

async function stripProjcache(ctx, sessionId) {
  const storage = service(ctx, 'storageDomain')
  if (!storage || typeof storage.get !== 'function') return false
  let removed = false
  for (const variant of idVariants(sessionId)) {
    try {
      const domain = storage.get('session_projcache')
      if (!domain || typeof domain.table !== 'function') return removed
      const table = domain.table('sessions')
      if (!table || typeof table.get !== 'function' || typeof table.delete !== 'function') return removed
      if (table.get(variant) === undefined) continue
      await table.delete(variant)
      removed = true
    } catch {
      /* unit closed or table absent */
    }
  }
  return removed
}

async function stripWorkspace(ctx, sessionId) {
  const storage = service(ctx, 'storageDomain')
  if (!storage || typeof storage.get !== 'function') return false
  let domain
  try {
    domain = storage.get('workspace')
  } catch {
    return false
  }
  if (!domain) return false
  const variants = new Set(idVariants(sessionId))
  let removed = false

  try {
    const table = domain.table('workspaces')
    for (const [workspaceId, record] of table.entries()) {
      if (!record || !Array.isArray(record.sessionIds)) continue
      const next = record.sessionIds.filter((id) => !variants.has(id))
      if (next.length === record.sessionIds.length) continue
      await table.put(workspaceId, { ...record, sessionIds: next })
      removed = true
    }
  } catch {
    /* unit closed or table absent */
  }

  try {
    const global = domain.global
    if (global && typeof global.get === 'function' && typeof global.set === 'function') {
      const state = global.get()
      if (state && typeof state === 'object') {
        let changed = false
        const patch = { ...state }
        for (const key of ['archivedSessionIds', 'pinnedSessionIds']) {
          const list = state[key]
          if (!Array.isArray(list)) continue
          const next = list.filter((id) => !variants.has(id))
          if (next.length !== list.length) {
            patch[key] = next
            changed = true
          }
        }
        if (changed) {
          await global.set(patch)
          removed = true
        }
      }
    }
  } catch {
    /* no global slot or unit closed */
  }

  return removed
}

// --- core delete --------------------------------------------------------------

async function deleteSessionCore(ctx, sessionId) {
  if (!SESSION_ID_RE.test(sessionId)) throw new DeleteError(`invalid session id: ${sessionId}`, 400)

  const liveBefore = hasLiveSession(ctx, sessionId)
  const stopped = await stopAgent(ctx, sessionId)
  const flushed = await flushSession(ctx, sessionId)
  const detached = detachSession(ctx, sessionId)

  // A session owned by another live consumer keeps its writer; deleting its
  // files underneath would let a later flush recreate them, so refuse instead
  // of half-deleting it.
  if (liveBefore && !detached) {
    throw new DeleteError(`session ${sessionId} is open in this app; open another session and retry`, 409)
  }

  // Disposal hooks (persistence close, final projection checkpoint) settle here
  // so they cannot recreate what is deleted next.
  await delay(300)

  if (hasLiveSession(ctx, sessionId)) {
    throw new DeleteError(`session ${sessionId} is still open; open another session and retry`, 409)
  }

  let dirRemoved = false
  let projRemoved = false

  // Sweep several times: a late disposal write may recreate the log directory
  // or the cached projection row just after the first removal.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (removeSessionDirs(sessionId)) dirRemoved = true
    if (await stripProjcache(ctx, sessionId)) projRemoved = true
    if (findSessionDirs(sessionId).length === 0) break
    await delay(250)
  }

  const remaining = findSessionDirs(sessionId)
  if (remaining.length > 0) {
    throw new DeleteError(`session files could not be removed: ${remaining.join(', ')}`, 500)
  }

  // Grouping authority goes last: a half-deleted session must not detach from
  // its workspace before its log is gone.
  const workspaceRemoved = await stripWorkspace(ctx, sessionId)

  if (!dirRemoved && !projRemoved && !workspaceRemoved && !detached && !flushed && !stopped) {
    throw new DeleteError(`session not found: ${sessionId}`, 404)
  }

  return {
    stopped,
    detached,
    flushed,
    dirRemoved,
    projRemoved,
    workspaceRemoved,
  }
}

// --- http plumbing ------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > 1e6) req.destroy()
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
    req.on('aborted', () => reject(new Error('aborted')))
  })
}

function sameOrigin(webServer, req) {
  const origin = req.headers.origin
  if (!origin) return true // non-browser caller on the loopback listener
  if (typeof webServer.getOrigin !== 'function') return true
  let expected
  try {
    expected = webServer.getOrigin()
  } catch {
    return true
  }
  return !expected || origin === expected
}

// --- plugin -------------------------------------------------------------------

function apply(ctx) {
  // webServer is OPTIONAL (a terminal-only profile has no web surface): the
  // routes register when the service exists, while the tool registers
  // unconditionally, so the plugin never waits on a service a profile will
  // never provide.
  ctx.inject(['webServer'], (sub) => {
    const webServer = sub.webServer

    sub.effect(() => webServer.register({
      kind: 'exact',
      path: ROUTE_PING,
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        sendJson(res, 200, { ok: true, plugin: name })
      },
    }), 'session-delete: ping route')

    sub.effect(() => webServer.register({
      kind: 'exact',
      path: ROUTE_DELETE,
      handler: async (req, res) => {
        // No CORS preflight is answered and a JSON body is required, so a
        // cross-origin page cannot reach this route.
        if (req.method === 'OPTIONS') {
          res.statusCode = 405
          res.end()
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        if (!sameOrigin(webServer, req)) {
          sendJson(res, 403, { ok: false, error: 'origin not allowed' })
          return
        }
        let args = {}
        try {
          const body = await readJsonBody(req)
          if (body) args = JSON.parse(body)
        } catch {
          sendJson(res, 400, { ok: false, error: 'bad json body' })
          return
        }
        const sessionId = String(args.sessionId || '').trim()
        if (!sessionId) {
          sendJson(res, 400, { ok: false, error: 'sessionId required' })
          return
        }
        try {
          const result = await deleteSessionCore(ctx, sessionId)
          sendJson(res, 200, { ok: true, removed: [sessionId], ...result })
        } catch (error) {
          const status = error instanceof DeleteError && error.status ? error.status : 500
          sendJson(res, status, { ok: false, error: error && error.message ? error.message : String(error) })
        }
      },
    }), 'session-delete: delete route')
  })

  ctx.tools.register(defineTool({
    name: 'workbench_session_delete',
    description: 'Permanently delete one session of this workbench: stops the agent if it is running (cancel + quiescence), then removes its persisted log, projection-cache row and workspace accounting. This cannot be undone; use it only when the user asked to delete that exact session.',
    parameters: {
      sessionId: {
        type: 'string',
        required: true,
        description: 'The session id to delete (uuid or session-<uuid> form).',
      },
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: value }]
      },
    },
    async execute(args, exec) {
      const sessionId = String(args.sessionId || '').trim()
      const selfId = exec && exec.agent && exec.agent.session ? exec.agent.session.id : undefined
      if (selfId && idVariants(selfId).includes(sessionId)) {
        return 'refused: a session cannot delete itself while its own turn is running. Delete it from the conversation header or the sidebar session menu instead.'
      }
      try {
        const result = await deleteSessionCore(ctx, sessionId)
        return [
          `deleted: ${sessionId}`,
          `agent stopped: ${result.stopped}`,
          `log removed: ${result.dirRemoved}`,
          `projection row removed: ${result.projRemoved}`,
          `workspace accounting removed: ${result.workspaceRemoved}`,
        ].join('\n')
      } catch (error) {
        return `delete failed: ${error && error.message ? error.message : String(error)}`
      }
    },
  }))
}

export { apply, inject, name }
