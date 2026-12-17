import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const SOURCE = 'packages/protocol/protocol.ts'
const COPIES = [
  'harnesses/claude-code/hooks/protocol.ts',
  'harnesses/opencode/protocol.ts',
]

const text = readFileSync(SOURCE, 'utf8')

if (process.argv[2] === '--check') {
  const stale = COPIES.filter(
    path => !existsSync(path) || readFileSync(path, 'utf8') !== text,
  )
  if (stale.length > 0) {
    process.stderr.write(
      `These copies of ${SOURCE} are missing or differ:\n${stale.map(path => `  ${path}\n`).join('')}Edit ${SOURCE}, then run 'bun run protocol:sync'.\n`,
    )
    process.exit(1)
  }
  process.stdout.write(`${String(COPIES.length)} copies match ${SOURCE}.\n`)
} else {
  for (const path of COPIES) {
    writeFileSync(path, text)
  }
  process.stdout.write(`Copied ${SOURCE} to ${COPIES.join(' and ')}.\n`)
}
