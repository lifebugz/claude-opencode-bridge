# claude-opencode-bridge

Lets any running Claude Code session send a message to any opencode session on
the same computer, and the other way round. No launch flags, no dialogs, no
network ports.

Each side gets two tools:

| Side        | Tools                                        |
| :---------- | :------------------------------------------- |
| Claude Code | `list_opencode_sessions`, `send_to_opencode` |
| opencode    | `list_claude_sessions`, `send_to_claude`     |

A message arrives as a new prompt in the other session. Its first line says who
sent it and the exact tool and target to answer with. The text follows between
two marker lines that carry a random id made for that message, so a message
cannot pass part of itself off as a header. The agent answers only if it
decides an answer is needed: nothing is forwarded on its own.

## Harnesses

A harness is the coding tool the bridge runs in. Each one has its own folder.

| Harness     | Folder                  | What it is                                           |
| :---------- | :---------------------- | :--------------------------------------------------- |
| Claude Code | `harnesses/claude-code` | a mod (a plugin with a hooks module), `agent-bridge` |
| opencode    | `harnesses/opencode`    | an opencode plugin, `claude-bridge`                  |

## Install

Claude Code 2.1.352 and opencode 2.6.1 were used to test it.

### Claude Code

From the [lifebugz marketplace](https://github.com/lifebugz/cc-marketplace), at
the user scope, so every session loads it:

```shell
/plugin marketplace add lifebugz/cc-marketplace
/plugin install agent-bridge@lifebugz
```

`send_to_opencode` goes through Claude Code's normal permission check, so in
the default permission mode Claude asks you before each send. To skip the
question, allow the tool in `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__agent-bridge__send_to_opencode"] } }
```

### opencode

Install it from Git with opencode's own command:

```shell
opencode plugin add 'github:lifebugz/claude-opencode-bridge#main::path:harnesses/opencode'
```

opencode fetches the `harnesses/opencode` folder and its one dependency, and
adds the plugin to `~/.config/opencode/opencode.jsonc`. The server reloads its
config on its own, so the plugin is active at once, with no restart. At startup
the server checks the plugin for updates, so a new commit on `main` reaches you
without another install.

The reload cancels any question or permission prompt that an opencode session
is waiting on, so answer those before you install.

## Use

Ask in plain words, for example in Claude Code: "send the opencode session in
the api folder a note that the schema changed". Claude calls
`list_opencode_sessions`, picks the session and calls `send_to_opencode`.

An agent treats a message from another session as a request from another
agent, not from you. It may decide a request is outside what you asked it to do
and not act on it. If you want it to answer such messages, say so in that
session.

## How it works

```
~/.local/state/agent-bridge/            folders 0700: only your user can read them
  claude/<claude-pid>/
    session.json          who this Claude Code session is
    inbox/<time>-<random>.json   messages waiting for it
```

- **opencode → Claude Code.** `send_to_claude` writes one JSON file into the
  target session's `inbox/` (a temporary file, then a rename, so the reader
  never sees half a file). The Claude Code mod reads its inbox every second,
  submits each message as a prompt, and deletes the file. A busy session gets
  the prompt once its turn ends.
- **Claude Code → opencode.** `send_to_opencode` runs
  `opencode api session.synthetic` with `delivery: "queue"`. The message shows
  in the opencode TUI as `◈ Claude Code: <first line>`.
- **Why the folder is named by process id (pid).** `/clear` keeps the Claude
  Code process but gives it a new session id. The pid stays the same, and the
  mod writes the new session id into `session.json` within a second.
- **Cleanup.** A Claude Code session deletes its folder when it exits, but not
  on `/clear`. A crash leaves the folder behind, so `list_claude_sessions`
  skips every folder whose pid is no longer running.
- **Loop guard.** The mod delivers at most 30 messages per opencode session per
  hour. It holds the rest, shows a toast, and delivers them once the hour has
  room again.
- **Trust.** Any program running as your user can write to the inbox, the
  same trust boundary Claude Code's own inbox socket has.

`session.json` and the inbox files carry `"version": 1`. Their shapes are in
[`packages/protocol/protocol.ts`](packages/protocol/protocol.ts).

## Known gaps

- Not tested: the desktop app, VS Code, and `claude -p` sessions.
- opencode started with `--standalone` runs a private server that
  `send_to_opencode` cannot reach.
- The session name in `session.json` is the one you set with `/rename`. A
  reload or update of the mod forgets it until your next prompt.
- A crashed session's folder stays until you delete it. If a new process
  later gets the same pid, that folder looks alive.

## Layout

```
packages/protocol/       the file format both harnesses share, edited only here
harnesses/claude-code/   the Claude Code mod: the folder the marketplace installs
harnesses/opencode/      the opencode plugin
tooling/                 TypeScript and ESLint configs, Claude Code mod API types, scripts
```

A Claude Code mod can import only files inside its own folder, and both
installs take only their harness folder: the marketplace's `git-subdir` source
and opencode's `::path:` selector. So `bun run protocol:sync`
copies `packages/protocol/protocol.ts` into both harnesses, and
`bun run protocol:check` fails when a copy differs from it. Edit the source,
never a copy.

## Develop

```shell
bun install
(cd harnesses/opencode && bun install)
bun run check
```

`check` runs, in order: the types version check, the protocol copy check, the
TypeScript check, ESLint, Prettier, the mod's tests (`claude plugin test`) and
`claude plugin validate`.

To run the mod from this folder in one session:
`claude --plugin-dir harnesses/claude-code`. After a Claude Code update, load it
once that way, then run `bun run types:sync`.
