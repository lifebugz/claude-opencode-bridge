import type { EngineInterface, Register, Timer } from 'claude-code'

import {
  formatOpencodeSessions,
  GUARD_LIMIT,
  heldToast,
  inboundForClaude,
  outboundForOpencode,
  parseOpencodeSessions,
  recentSends,
} from './bridge'
import type { ClaudeSessionRecord } from './protocol'
import {
  claudeDir,
  claudeRoot,
  INBOX_DIR,
  isInboxFileName,
  isOpencodeSessionId,
  parseInboxMessage,
  PROTOCOL_VERSION,
  SESSION_FILE,
  stateRoot,
} from './protocol'

const LIST_TOOL = 'mcp__agent-bridge__list_opencode_sessions'
const SEND_TOOL = 'mcp__agent-bridge__send_to_opencode'
const POLL_MS = 1000
const OPENCODE_TIMEOUT_MS = 30_000
const KEPT_SESSIONS = '30'

interface Identity {
  readonly home: string
  readonly pid: number
  readonly dir: string
  readonly startedAt: number
}

let identity: Identity | undefined
let record: ClaudeSessionRecord | undefined
let title: string | null = null
let replyTool = SEND_TOOL
let poll: Timer | undefined
let isPolling = false
let lastFailure: string | undefined
const sendsBySender = new Map<string, number[]>()
const heldSenders = new Set<string>()

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function reportFailure($: EngineInterface, what: string, error: unknown): void {
  const text = `agent-bridge: ${what}: ${messageOf(error)}`
  $.ui.log(text, { to: 'debug' })
  if (text !== lastFailure) {
    lastFailure = text
    $.ui.toast(text)
  }
}

async function run(
  $: EngineInterface,
  argv: readonly string[],
): Promise<string> {
  const result = await $.process.run(argv, { timeoutMs: OPENCODE_TIMEOUT_MS })
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim()
    const detail = (stderr === '' ? result.stdout.trim() : stderr).slice(0, 500)
    throw new Error(
      `${argv.slice(0, 3).join(' ')} exited ${String(result.exitCode)}: ${detail}`,
    )
  }
  return result.stdout
}

async function makeIdentity($: EngineInterface): Promise<Identity> {
  const env = await $.process.hookEnv()
  const pid = Number(env['CLAUDE_PID'])
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`CLAUDE_PID is ${JSON.stringify(env['CLAUDE_PID'])}`)
  }
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') {
    throw new Error('HOME is not set')
  }
  const dir = claudeDir(home, pid)
  const inbox = `${dir}/${INBOX_DIR}`
  await run($, ['mkdir', '-p', inbox])
  await run($, ['chmod', '700', stateRoot(home), claudeRoot(home), dir, inbox])
  return { home, pid, dir, startedAt: await $.clock.now() }
}

async function writeRecord($: EngineInterface, own: Identity): Promise<void> {
  const sessionId = await $.session.id()
  const cwd = await $.session.cwd()
  if (
    record?.sessionId === sessionId &&
    record.name === title &&
    record.cwd === cwd
  ) {
    return
  }
  const next: ClaudeSessionRecord = {
    version: PROTOCOL_VERSION,
    pid: own.pid,
    sessionId,
    name: title,
    cwd,
    startedAt: own.startedAt,
    updatedAt: await $.clock.now(),
  }
  const path = `${own.dir}/${SESSION_FILE}`
  await $.fs.write(`${path}.tmp`, `${JSON.stringify(next, null, 2)}\n`)
  await $.fs.rename(`${path}.tmp`, path)
  record = next
}

async function deliver($: EngineInterface, own: Identity): Promise<void> {
  const inbox = `${own.dir}/${INBOX_DIR}`
  const names = (await $.fs.list(inbox))
    .filter(entry => entry.kind === 'file' && isInboxFileName(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b))
  for (const name of names) {
    const path = `${inbox}/${name}`
    let message
    try {
      message = parseInboxMessage(await $.fs.read(path))
    } catch (error) {
      await $.fs.rename(path, `${path}.rejected`)
      reportFailure($, `set aside ${name}, which is not a valid message`, error)
      continue
    }
    const sender = message.from.sessionID
    const now = await $.clock.now()
    const recent = recentSends(sendsBySender.get(sender) ?? [], now)
    if (recent.length >= GUARD_LIMIT) {
      if (!heldSenders.has(sender)) {
        heldSenders.add(sender)
        $.ui.toast(heldToast(message.from))
      }
      continue
    }
    heldSenders.delete(sender)
    sendsBySender.set(sender, [...recent, now])
    await $.fs.remove(path)
    await $.prompt.submit({
      text: inboundForClaude(message, replyTool, crypto.randomUUID()),
    })
  }
}

async function tick($: EngineInterface): Promise<void> {
  if (isPolling || identity === undefined) {
    return
  }
  isPolling = true
  try {
    await writeRecord($, identity)
    await deliver($, identity)
  } catch (error) {
    reportFailure($, 'the inbox poll failed', error)
  } finally {
    isPolling = false
  }
}

async function registerTools($: EngineInterface): Promise<void> {
  await $.tool.register({
    name: 'list_opencode_sessions',
    description:
      'Lists the opencode sessions on this machine (the shared opencode server): id, status, title and folder. Use it to find the session_id for send_to_opencode.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    isDeferred: false,
  })
  const send = await $.tool.register({
    name: 'send_to_opencode',
    description:
      "Sends a message to an opencode session on this machine. The message reaches that session's agent as a new message, queued if it is busy. It may answer later with its own tool; the answer arrives here as a new message. Use only when the user asks you to talk to an opencode session, or to answer a message that came from one.",
    inputSchema: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description:
            'The opencode session id (starts with ses_), from list_opencode_sessions or from the message you are answering.',
        },
        text: { type: 'string', description: 'The message.' },
      },
      required: ['session_id', 'text'],
      additionalProperties: false,
    },
    isDeferred: false,
  })
  replyTool = send.tool
}

async function listOpencode($: EngineInterface): Promise<string> {
  const [list, active] = await Promise.all([
    run($, [
      'opencode',
      'api',
      'session.list',
      '--param',
      'parentID=null',
      '--param',
      'archived=false',
      '--param',
      `limit=${KEPT_SESSIONS}`,
    ]),
    run($, ['opencode', 'api', 'session.active']),
  ])
  return formatOpencodeSessions(
    parseOpencodeSessions(list, active),
    await $.clock.now(),
  )
}

async function sendToOpencode(
  $: EngineInterface,
  sessionId: unknown,
  text: unknown,
): Promise<string> {
  if (typeof sessionId !== 'string' || !isOpencodeSessionId(sessionId)) {
    throw new Error(
      `session_id ${JSON.stringify(sessionId)} is not an opencode session id (ses_...)`,
    )
  }
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('text is empty')
  }
  if (identity === undefined) {
    throw new Error('this session is not registered with agent-bridge')
  }
  await writeRecord($, identity)
  if (record === undefined) {
    throw new Error('this session has no record yet')
  }
  const delivery = outboundForOpencode(record, text, crypto.randomUUID())
  await run($, [
    'opencode',
    'api',
    'session.synthetic',
    '--param',
    `sessionID=${sessionId}`,
    '-d',
    JSON.stringify({ ...delivery, delivery: 'queue' }),
  ])
  return `Sent to opencode session ${sessionId}. Its agent reads it as a new message (queued if it is busy). If it answers, the answer arrives here as a new message: do not wait or poll for it.`
}

function rememberTitle(sessionTitle: string | undefined): void {
  if (sessionTitle !== undefined && sessionTitle !== '') {
    title = sessionTitle
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      identity ??= await makeIdentity($)
      await registerTools($)
      record = undefined
      await writeRecord($, identity)
      poll?.cancel()
      poll = $.clock.every(POLL_MS, () => {
        void tick($)
      })
    } catch (error) {
      reportFailure($, 'could not start', error)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      title = null
      return next(e)
    }
    poll?.cancel()
    poll = undefined
    if (identity !== undefined) {
      try {
        await run($, ['rm', '-rf', identity.dir])
      } catch (error) {
        reportFailure($, 'could not remove its folder', error)
      }
    }
    return next(e)
  })

  on('classic.SessionStart', async (_$, e, next) => {
    rememberTitle(e.session_title)
    return next(e)
  })

  on('classic.UserPromptSubmit', async (_$, e, next) => {
    rememberTitle(e.session_title)
    return next(e)
  })

  on('tool.call', { tool: LIST_TOOL }, async $ => ({
    result: await listOpencode($),
  })).catch((_$, _e, next) => ({
    result: `agent-bridge could not list opencode sessions: ${next.error.message ?? next.error.kind}`,
  }))

  on('tool.run', { tool: SEND_TOOL }, async ($, e) => ({
    result: await sendToOpencode($, e['session_id'], e['text']),
  })).catch((_$, _e, next) => ({
    deny: `agent-bridge could not send: ${next.error.message ?? next.error.kind}`,
  }))
}
