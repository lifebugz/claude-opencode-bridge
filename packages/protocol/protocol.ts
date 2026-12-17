export const PROTOCOL_VERSION = 1

export const SESSION_FILE = 'session.json'
export const INBOX_DIR = 'inbox'

export const OPENCODE_LIST_TOOL = 'list_claude_sessions'
export const OPENCODE_SEND_TOOL = 'send_to_claude'

export interface ClaudeSessionRecord {
  readonly version: typeof PROTOCOL_VERSION
  readonly pid: number
  readonly sessionId: string
  readonly name: string | null
  readonly cwd: string
  readonly startedAt: number
  readonly updatedAt: number
}

export interface OpencodeSender {
  readonly kind: 'opencode'
  readonly sessionID: string
  readonly title: string | null
  readonly directory: string
}

export interface InboxMessage {
  readonly version: typeof PROTOCOL_VERSION
  readonly id: string
  readonly from: OpencodeSender
  readonly text: string
  readonly createdAt: number
}

const INBOX_FILE = /^\d{13}-[a-z0-9]{8}\.json$/
const OPENCODE_SESSION_ID = /^ses_[A-Za-z0-9]+$/
const PID = /^[1-9]\d*$/

export function stateRoot(home: string): string {
  return `${home}/.local/state/agent-bridge`
}

export function claudeRoot(home: string): string {
  return `${stateRoot(home)}/claude`
}

export function claudeDir(home: string, pid: number): string {
  return `${claudeRoot(home)}/${String(pid)}`
}

export function inboxFileName(createdAt: number, suffix: string): string {
  return `${String(createdAt).padStart(13, '0')}-${suffix}.json`
}

export function isInboxFileName(name: string): boolean {
  return INBOX_FILE.test(name)
}

export function isOpencodeSessionId(id: string): boolean {
  return OPENCODE_SESSION_ID.test(id)
}

export function isPidName(name: string): boolean {
  return PID.test(name)
}

type Json = Readonly<Record<string, unknown>>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field<T>(
  record: Json,
  key: string,
  is: (value: unknown) => value is T,
  what: string,
): T {
  const value = record[key]
  if (!is(value)) {
    throw new Error(`"${key}" is not ${what}`)
  }
  return value
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function parseObject(text: string): Json {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value)) {
    throw new Error('not a JSON object')
  }
  const version = value['version']
  if (version !== PROTOCOL_VERSION) {
    throw new Error(
      `version ${JSON.stringify(version)}, not ${String(PROTOCOL_VERSION)}`,
    )
  }
  return value
}

export function parseSessionRecord(text: string): ClaudeSessionRecord {
  const record = parseObject(text)
  return {
    version: PROTOCOL_VERSION,
    pid: field(record, 'pid', isCount, 'a process id'),
    sessionId: field(record, 'sessionId', isString, 'a string'),
    name: field(record, 'name', isNullableString, 'a string or null'),
    cwd: field(record, 'cwd', isString, 'a string'),
    startedAt: field(record, 'startedAt', isCount, 'a time'),
    updatedAt: field(record, 'updatedAt', isCount, 'a time'),
  }
}

function parseSender(value: unknown): OpencodeSender {
  if (!isRecord(value) || value['kind'] !== 'opencode') {
    throw new Error('"from" is not an opencode sender')
  }
  const sessionID = field(value, 'sessionID', isString, 'a string')
  if (!isOpencodeSessionId(sessionID)) {
    throw new Error('"from.sessionID" is not an opencode session id')
  }
  return {
    kind: 'opencode',
    sessionID,
    title: field(value, 'title', isNullableString, 'a string or null'),
    directory: field(value, 'directory', isString, 'a string'),
  }
}

export function parseInboxMessage(text: string): InboxMessage {
  const record = parseObject(text)
  return {
    version: PROTOCOL_VERSION,
    id: field(record, 'id', isString, 'a string'),
    from: parseSender(record['from']),
    text: field(record, 'text', isString, 'a string'),
    createdAt: field(record, 'createdAt', isCount, 'a time'),
  }
}

const FIELD_MAX = 200

const LINE_BREAKING = /[\p{Cc}\u2028\u2029"]/gu

export function oneLine(text: string): string {
  const flat = text.replace(LINE_BREAKING, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > FIELD_MAX ? `${flat.slice(0, FIELD_MAX - 1)}…` : flat
}
