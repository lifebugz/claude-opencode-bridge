import { randomBytes } from 'node:crypto'
import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { Plugin } from '@opencode/plugin'

import type { ClaudeSessionRecord, InboxMessage } from './protocol'
import {
  claudeDir,
  claudeRoot,
  INBOX_DIR,
  inboxFileName,
  isPidName,
  OPENCODE_LIST_TOOL,
  OPENCODE_SEND_TOOL,
  oneLine,
  parseSessionRecord,
  PROTOCOL_VERSION,
  SESSION_FILE,
} from './protocol'

interface LiveSession {
  readonly record: ClaudeSessionRecord
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function liveSessions(home: string): Promise<{
  readonly live: readonly LiveSession[]
  readonly problems: readonly string[]
}> {
  let names: string[]
  try {
    names = await readdir(claudeRoot(home))
  } catch (error) {
    if (isMissing(error)) {
      return { live: [], problems: [] }
    }
    throw error
  }
  const live: LiveSession[] = []
  const problems: string[] = []
  for (const name of names.filter(isPidName)) {
    const path = `${claudeRoot(home)}/${name}/${SESSION_FILE}`
    let record: ClaudeSessionRecord
    try {
      record = parseSessionRecord(await readFile(path, 'utf8'))
    } catch (error) {
      if (!isMissing(error)) {
        problems.push(
          `${path}: ${oneLine(error instanceof Error ? error.message : String(error))}`,
        )
      }
      continue
    }
    if (String(record.pid) === name && isAlive(record.pid)) {
      live.push({ record })
    }
  }
  live.sort((a, b) => b.record.updatedAt - a.record.updatedAt)
  return { live, problems }
}

function describe(record: ClaudeSessionRecord): string {
  const name = record.name === null ? '' : oneLine(record.name)
  const quoted = name === '' ? '' : ` "${name}"`
  return `pid ${String(record.pid)}, session ${oneLine(record.sessionId)}${quoted} in ${oneLine(record.cwd)}`
}

function listing(
  live: readonly LiveSession[],
  problems: readonly string[],
): string {
  const rows =
    live.length === 0
      ? ['No running Claude Code session has agent-bridge loaded.']
      : [
          `Running Claude Code sessions. Pass the pid as target to ${OPENCODE_SEND_TOOL}:`,
          ...live.map(({ record }) => `- ${describe(record)}`),
        ]
  return problems.length === 0
    ? rows.join('\n')
    : [...rows, '', 'Unreadable entries, skipped:', ...problems].join('\n')
}

function stringField(input: unknown, key: string): string {
  if (typeof input === 'object' && input !== null && key in input) {
    const value: unknown = Reflect.get(input, key)
    if (typeof value === 'string' && value.trim() !== '') {
      return value
    }
  }
  throw new Error(`${key} must be a non-empty string`)
}

async function deliver(
  home: string,
  target: ClaudeSessionRecord,
  message: InboxMessage,
): Promise<void> {
  const inbox = `${claudeDir(home, target.pid)}/${INBOX_DIR}`
  const name = inboxFileName(message.createdAt, randomBytes(4).toString('hex'))
  const temporary = `${inbox}/.${name}.tmp`
  await writeFile(temporary, `${JSON.stringify(message, null, 2)}\n`, {
    mode: 0o600,
  })
  await rename(temporary, `${inbox}/${name}`)
}

export default Plugin.define({
  id: 'claude-bridge',
  async setup(ctx) {
    const home = homedir()
    await ctx.tool.transform(editor => {
      editor.add({
        name: OPENCODE_LIST_TOOL,
        description:
          'Lists the running Claude Code sessions on this machine that can receive messages: pid, session id, name and folder.',
        input: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        async execute() {
          const { live, problems } = await liveSessions(home)
          return { content: listing(live, problems) }
        },
      })
      editor.add({
        name: OPENCODE_SEND_TOOL,
        description:
          'Sends a message to a running Claude Code session on this machine. It reaches that session as a new prompt once it is idle. It may answer later with its own tool; the answer arrives here as a new message. Use only when the user asks you to talk to a Claude Code session, or to answer a message that came from one.',
        input: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: `The Claude Code session's pid (preferred: it survives /clear) or session id, from ${OPENCODE_LIST_TOOL} or from the message you are answering.`,
            },
            text: { type: 'string', description: 'The message.' },
          },
          required: ['target', 'text'],
          additionalProperties: false,
        },
        async execute(input, context) {
          const target = stringField(input, 'target')
          const text = stringField(input, 'text')
          const { live } = await liveSessions(home)
          const found = live.find(
            ({ record }) =>
              String(record.pid) === target || record.sessionId === target,
          )
          if (found === undefined) {
            throw new Error(
              `No running Claude Code session matches "${target}". ${listing(live, [])}`,
            )
          }
          const sender = await ctx.session.get({ sessionID: context.sessionID })
          const createdAt = Date.now()
          await deliver(home, found.record, {
            version: PROTOCOL_VERSION,
            id: `${String(createdAt)}-${randomBytes(6).toString('hex')}`,
            from: {
              kind: 'opencode',
              sessionID: context.sessionID,
              title: sender.title ?? null,
              directory: sender.location.directory,
            },
            text,
            createdAt,
          })
          return {
            content: `Sent to Claude Code ${describe(found.record)}. It reads it as a new prompt once it is idle. If it answers, the answer arrives here as a new message: do not wait or poll for it.`,
          }
        },
      })
    })
  },
})
