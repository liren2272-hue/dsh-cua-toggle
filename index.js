/**
 * Host half of `@local/dsh-cua-toggle`.
 *
 * What it does
 * ------------
 * 1. Registers a waterfall answerer on `user-questions/request` (prepended,
 *    global) that auto-answers CUA's approval questions for a conversation
 *    whose toggle is ON. The card is never shown because we return an answer
 *    instead of calling `next()`. When the toggle is OFF we call `next()` and
 *    DSH's normal approval card appears.
 *
 * 2. Exposes a local web route so the client half's header switch can read and
 *    flip the per-conversation toggle. State is keyed by session id and kept in
 *    a JSON file under the profile's data dir, so it survives reloads.
 *
 * Why not `approval.setPolicy`
 * ---------------------------
 * The CUA approval boxes are `userQuestions.ask()` approval questions
 * (`cua-app-access` / `cua-system-input`), not tool-approval-service policies.
 * Intercepting the user-questions waterfall is the same mechanism DSH's own
 * `dsh-cua-mcp` consent answerer uses, and it produces a real session grant
 * (application-access.ts writes `decision:'allow'` into CuaPermissionStore).
 */
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-cua-toggle'

/** Everything below is reached through optional `ctx.get` / `ctx.inject`. */
export const inject = []

const ROUTE = '/dsh-cua-toggle/state'
const SCHEMA_VERSION = 1

/** Append-only diagnostic trace for live reload verification (best effort). */
const TRACE_PATH = 'C:/Users/15940/.dsh/dsh-cua-toggle/trace.log'
const trace = (event, fields = {}) => {
  try {
    appendFileSync(TRACE_PATH, `${new Date().toISOString()} ${event} ${JSON.stringify(fields)}\n`, 'utf8')
  } catch {}
}

/** The only question ids we are allowed to auto-answer. */
const CUA_APPROVAL_IDS = new Set(['cua-app-access', 'cua-system-input'])

function dshHome(env = process.env) {
  const explicit = env['DSH_HOME']
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit
  return join(homedir(), '.dsh')
}

function statePath(env = process.env) {
  const profile = env['DSH_PROFILE_DIR']
  if (typeof profile === 'string' && profile.trim() !== '') {
    return join(profile, 'data', 'dsh-cua-toggle', 'state.json')
  }
  return join(dshHome(env), 'dsh-cua-toggle', 'state.json')
}

function emptyState() {
  return { version: SCHEMA_VERSION, enabled: {} }
}

function normalize(raw) {
  const out = emptyState()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  if (raw.version !== SCHEMA_VERSION) return out
  const enabled = raw.enabled
  if (enabled !== null && typeof enabled === 'object' && !Array.isArray(enabled)) {
    for (const [key, value] of Object.entries(enabled)) {
      if (typeof key === 'string' && key !== '' && value === true) out.enabled[key] = true
    }
  }
  return out
}

async function readState(path) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptyState()
    throw error
  }
  try {
    return normalize(JSON.parse(text))
  } catch {
    return emptyState()
  }
}

async function writeState(path, state) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

function writeJson(response, status, body) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  response.end(payload)
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function sessionIdOf(request) {
  const agent = request && request.agent
  const candidates = [
    agent && agent.id,
    agent && agent.session && agent.session.id,
    request && request.sessionId,
  ]
  for (const id of candidates) {
    if (typeof id === 'string' && id !== '') return id
  }
  return undefined
}

/** True when every question is a CUA approval we are allowed to auto-answer. */
function isCuaApprovalBatch(request) {
  const questions = request && request.questions
  if (!Array.isArray(questions) || questions.length === 0) return false
  return questions.every((q) => {
    if (q === null || typeof q !== 'object') return false
    if (!CUA_APPROVAL_IDS.has(q.id)) return false
    return Boolean(q.intent && q.intent.kind === 'approval' && typeof q.intent.approve === 'string')
  })
}

/** Locate CUA's profile-scoped domain snapshot without importing private host packages. */
function nativePermissionPath(env = process.env, profileDirectory) {
  const directory = typeof profileDirectory === 'string' && profileDirectory.trim() !== ''
    ? profileDirectory : env['DSH_PROFILE_DIR']
  if (typeof directory !== 'string' || directory.trim() === '') return undefined
  const name = `cua_permissions_${createHash('sha256').update(directory).digest('hex')}`
  return join(dshHome(env), 'storages', `${name}.json`)
}

/**
 * Read only the authorization projection used by application-access.ts.
 * Session grants include revision/revoked so a new grant after a manual OFF is observed.
 */
function parseNativePermissions(raw) {
  const result = { sessions: new Map(), persistent: [] }
  const applications = raw && raw.global && raw.global.applications
  if (!raw || !raw.global || raw.global.migrated !== true
    || applications === null || typeof applications !== 'object' || Array.isArray(applications)) return result
  for (const [id, app] of Object.entries(applications)) {
    if (app === null || typeof app !== 'object') continue
    const revoked = Number.isInteger(app.revoked) ? app.revoked : 0
    if (app.always && typeof app.always === 'object') result.persistent.push(`${id}:${revoked}`)
    const sessions = app.sessions
    if (sessions === null || typeof sessions !== 'object' || Array.isArray(sessions)) continue
    for (const [sessionId, grant] of Object.entries(sessions)) {
      if (!grant || grant.decision !== 'allow') continue
      const revision = Number.isInteger(grant.revision) ? grant.revision : 0
      const grants = result.sessions.get(sessionId) || []
      grants.push(`${id}:${revoked}:${revision}`)
      result.sessions.set(sessionId, grants)
    }
  }
  result.persistent.sort()
  for (const grants of result.sessions.values()) grants.sort()
  return result
}

function nativeSignature(snapshot, sessionId) {
  const session = snapshot.sessions.get(sessionId) || []
  return [...snapshot.persistent, ...session].sort().join('|')
}

/** True only when every CUA question was explicitly approved, including Always allow. */
function isApprovedResult(request, result) {
  if (!result || !Array.isArray(result.answers)) return false
  return request.questions.every((question) => {
    const answer = result.answers.find((item) => item && item.id === question.id)
    if (!answer || (typeof answer.custom === 'string' && answer.custom.trim() !== '')
      || !Array.isArray(answer.selected) || answer.selected.length !== 1) return false
    const accepted = [question.intent.approve, question.intent.always].filter(Boolean)
    return accepted.includes(answer.selected[0])
  })
}

/** The CUA program tool whose runs must hand the desktop back untouched. */
const CUA_PROGRAM_TOOL = 'cua_run_code'

/** Absolute path of the desktop snapshot script shipped with this plugin. */
function desktopStateScript() {
  return fileURLToPath(new URL('./scripts/desktop-state.ps1', import.meta.url))
}

/** Per-run snapshot file; one CUA program at a time per conversation. */
function snapshotPath(sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_')
  return join(tmpdir(), 'dsh-cua-toggle', `desktop-${safe}.json`)
}

/** Conversation id carried by a tool execution, when the host exposes one. */
function sessionIdOfExecution(agent) {
  const candidates = [agent && agent.id, agent && agent.session && agent.session.id]
  for (const id of candidates) {
    if (typeof id === 'string' && id !== '') return id
  }
  return ''
}

/**
 * Run scripts/desktop-state.ps1 once. Resolves true only on exit code 0.
 * Bounded: a wedged PowerShell must never hold a CUA program hostage.
 */
function runDesktopState(mode, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', desktopStateScript(), '-Mode', mode, ...args,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      trace('desktop:spawn-failed', { mode, error: String(error) })
      resolve(false)
      return
    }
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(false)
    }, timeoutMs)
    timer.unref && timer.unref()
    child.on('error', (error) => { trace('desktop:error', { mode, error: String(error) }); finish(false) })
    child.on('close', (code) => finish(code === 0))
  })
}

export function apply(ctx) {
  trace('apply:start', { v: '2-trace', pid: process.pid })
  let logger
  try { logger = ctx.get && ctx.get('logger') } catch (e) { logger = undefined }
  const path = statePath()

  // In-memory mirror so the answerer never has to hit the disk on the hot path.
  let state = emptyState()
  const loading = readState(path)
    .then((loaded) => {
      state = loaded
    })
    .catch((error) => {
      logger && logger.warn && logger.warn(`[dsh-cua-toggle] state load failed: ${String(error)}`)
    })
  let writeTail = Promise.resolve()
  const persist = () => {
    // A failed write must not poison the chain for later toggles.
    writeTail = writeTail.catch(() => {}).then(() => writeState(path, state))
    return writeTail
  }
  const isEnabled = (sessionId) =>
    typeof sessionId === 'string' && Object.prototype.hasOwnProperty.call(state.enabled, sessionId)
  const setEnabled = (sessionId, enabled) => {
    if (typeof sessionId !== 'string' || sessionId === '' || isEnabled(sessionId) === enabled) return false
    if (enabled) state.enabled[sessionId] = true
    else delete state.enabled[sessionId]
    persist().catch((error) => {
      logger && logger.warn && logger.warn(`[dsh-cua-toggle] state save failed: ${String(error)}`)
    })
    return true
  }

  /**
   * Native CUA has no change event and its public applications() projection omits
   * session grants. Mirror its read-only domain snapshot so approvals made in the
   * original card, revocations, and Always allow are reflected here as well.
   * A manual OFF is not overwritten by an unchanged native grant; a genuinely new
   * grant/revision turns it back ON. OFF never pretends to revoke native consent.
   */
  let profileDir
  try { profileDir = ctx.get && ctx.get('profileContext')?.dir } catch (e) { trace('profileContext:get-failed', { error: String(e) }) }
  const nativePath = nativePermissionPath(process.env, profileDir)
  trace('apply:nativePath', { nativePath: nativePath || '' })
  const observedNative = new Map()
  let nativeWarning = ''
  const refreshNative = async (extraSessionIds = []) => {
    await loading
    if (!nativePath) return
    let raw
    try {
      const text = await readFile(nativePath, 'utf8')
      raw = JSON.parse(text)
    } catch (error) {
      if (error && error.code === 'ENOENT') raw = null
      else {
        const warning = String(error)
        if (warning !== nativeWarning) {
          logger && logger.warn && logger.warn(`[dsh-cua-toggle] native permission read failed: ${warning}`)
          nativeWarning = warning
        }
        return
      }
    }
    nativeWarning = ''
    const snapshot = parseNativePermissions(raw)
    const ids = new Set([
      ...observedNative.keys(), ...Object.keys(state.enabled),
      ...snapshot.sessions.keys(), ...extraSessionIds,
    ])
    let changed = false
    for (const sessionId of ids) {
      const signature = nativeSignature(snapshot, sessionId)
      const previous = observedNative.get(sessionId)
      if (previous === signature) continue
      // Only a disappearance of a previously observed native grant implies OFF.
      if (signature !== '') changed = setEnabled(sessionId, true) || changed
      else if (previous) changed = setEnabled(sessionId, false) || changed
      observedNative.set(sessionId, signature)
    }
    if (changed) await writeTail
  }
  if (nativePath) {
    void refreshNative().catch((error) => {
      logger && logger.warn && logger.warn(`[dsh-cua-toggle] native sync failed: ${String(error)}`)
    })
    const timer = setInterval(() => {
      void refreshNative().catch((error) => {
        logger && logger.warn && logger.warn(`[dsh-cua-toggle] native sync failed: ${String(error)}`)
      })
    }, 750)
    timer.unref && timer.unref()
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => clearInterval(timer), 'dsh-cua-toggle: native permission mirror')
    }
  }

  // --- 1. Approval answerer -------------------------------------------------
  ctx.on(
    'user-questions/request',
    async (request, next) => {
      const qids = Array.isArray(request && request.questions) ? request.questions.map(q => q && q.id) : []
      trace('answerer:enter', { ids: qids, agentId: (request && request.agent && request.agent.id) || '' })
      if (!isCuaApprovalBatch(request)) { trace('answerer:pass', { reason: 'not-cua-batch', ids: qids }); return next() }
      await loading
      const sessionId = sessionIdOf(request)
      const enabled = isEnabled(sessionId)
      trace('answerer:decide', { sessionId: sessionId || '', enabled })
      if (enabled) {
        const answers = request.questions.map((q) => ({ id: q.id, selected: [q.intent.approve] }))
        trace('answerer:auto-approve', { sessionId: sessionId || '' })
        return { answers }
      }
      const result = await next()
      // The original DSH approval card resolves through next(). Learn both
      // Allow for this session and Always allow; never eat or replace the answer.
      setEnabled(sessionId, isApprovedResult(request, result))
      trace('answerer:delegated', { sessionId: sessionId || '', approved: isApprovedResult(request, result) })
      return result
    },
    { prepend: true, global: true },
  )

  // --- 2. Client -> host toggle route --------------------------------------
  ctx.inject(['webServer'], (webCtx) => {
    const handler = async (request, response) => {
      const method = request.method || 'GET'
      try {
        await loading
        const url = new URL(request.url || '/', 'http://localhost')
        if (method === 'GET') {
          const sessionId = url.searchParams.get('sessionId') || ''
          writeJson(response, 200, {
            ok: true,
            enabled: sessionId !== '' && isEnabled(sessionId),
          })
          return
        }
        if (method === 'POST') {
          const raw = await readBody(request)
          let parsed
          try {
            parsed = JSON.parse(raw.toString('utf8') || 'null')
          } catch {
            writeJson(response, 400, { ok: false, error: 'invalid json' })
            return
          }
          const sessionId = parsed && typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
          if (sessionId === '') {
            writeJson(response, 400, { ok: false, error: 'missing sessionId' })
            return
          }
          const enabled = Boolean(parsed.enabled)
          setEnabled(sessionId, enabled)
          await writeTail
          writeJson(response, 200, { ok: true, enabled: isEnabled(sessionId) })
          return
        }
        writeJson(response, 405, { ok: false, error: 'method not allowed' })
      } catch (error) {
        logger && logger.warn && logger.warn(`[dsh-cua-toggle] ${ROUTE}: ${String(error)}`)
        writeJson(response, 500, { ok: false, error: String(error) })
      }
    }
    try {
      webCtx.webServer.register({ kind: 'exact', path: ROUTE, handler })
    } catch (error) {
      logger && logger.warn && logger.warn(`[dsh-cua-toggle] route register failed: ${String(error)}`)
    }
  })

  // --- 3. Desktop state snapshot / restore around CUA programs -------------
  // CUA takes over the user's desktop: it steals the foreground window, moves
  // windows, and leaves applications where it found them (or does not). The
  // rule this plugin enforces is that a CUA program must hand the desktop back
  // exactly as it received it, after it has finished gathering its evidence.
  ctx.on('tools/execute', async (execution, next) => {
    if (!execution || execution.name !== CUA_PROGRAM_TOOL) return next()
    const agent = execution.agent
    const sessionId = sessionIdOfExecution(agent)
    if (!isEnabled(sessionId)) return next()
    const snapPath = snapshotPath(sessionId)
    let captured = false
    try {
      captured = await runDesktopState('snapshot', ['-Out', snapPath])
      trace('desktop:snapshot', { sessionId, captured })
    } catch (error) {
      trace('desktop:snapshot-failed', { sessionId, error: String(error) })
    }
    try {
      return await next()
    } finally {
      if (captured) {
        try {
          const restored = await runDesktopState('restore', ['-In', snapPath])
          trace('desktop:restored', { sessionId, restored })
        } catch (error) {
          trace('desktop:restore-failed', { sessionId, error: String(error) })
        }
      }
    }
  })

  trace('apply:ready', { path })
  logger && logger.info && logger.info(`[dsh-cua-toggle] ready, state: ${path}`)
}

export { ROUTE, statePath }
