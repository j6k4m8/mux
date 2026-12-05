# Mux

Mux is a local-first desktop mail client: a Tauri 2 shell, a Svelte interface, and a Rust/SQLite core. macOS is the only platform that has been built and run.

The interface reads the local SQLite projection and nothing else, so ordinary navigation never waits on the network. A background worker syncs each account on its own cadence and pushes changes back out; the mailbox re-reads when it hears the `mux://mailbox-changed` event.

## The demo mailbox

[![The Mux inbox on macOS, with a four-message conversation open beside the thread list and a quick reply underneath.](website/images/mux-desktop.jpg)](docs/screenshots/mux-desktop.png)

<p>
  <a href="docs/screenshots/mux-narrow.png"><img src="website/images/mux-narrow.jpg" width="30%" alt="A narrow Mux window showing the same four inbox conversations in a single column."></a>
  <a href="docs/screenshots/mux-blocked.png"><img src="website/images/mux-blocked.jpg" width="65%" alt="A bike shop receipt in the reader, with two remote items blocked and a Load images button."></a>
</p>

Narrow windows give the inbox a single column. In the reader, you can read a receipt and decide whether to load its remote images.

## Run it on macOS

Requirements: Node.js 22.13 or newer, Rust stable, and the Xcode command line tools.

```bash
npm --prefix native install   # once
npm run dev                   # open the app
npm run build                 # build a local .app
```

The bundle lands under `native/src-tauri/target/release/bundle/macos/`. Signing matters more than it looks: a keychain item is bound to the identity that created it, and an ad-hoc signature is a hash of the binary, so without a stable identity macOS asks for the login password again after every rebuild. `npm run dev` handles that by finding your own Apple Development certificate in the keychain at build time. The committed bundle config signs ad-hoc, so set `signingIdentity` in a local override if you want release bundles to hold their keychain items too. Neither path is a Developer ID, so this is local use and not a distribution story.

A fresh database seeds a demo mailbox so that the first launch has something to read. To connect a real Gmail account, set up a client registration first: see [Google authorization](docs/GOOGLE_AUTHORIZATION_DEVELOPMENT.md).

## Layout

- `native/src` — the Svelte interface, plus the pure helpers the components share. Provider-agnostic by rule.
- `native/src-tauri/src` — the Rust core: store and migrations, search, the durable worker, provider adapters, the MIME/HTML trust boundary, keychain access.
- `scripts` — the repository-level gates `npm run verify` and `npm run build` call.
- `website` — the marketing site, built and deployed on its own.

## Providers

Account setup in Settings starts with an email address. `@gmail.com` continues directly to Google in the system browser; another domain first chooses Google Workspace or generic IMAP + SMTP. From then on a Gmail account bootstraps, follows the history feed, reconciles labels, and applies archive/read/star/trash mutations through the durable journal.

Other mailboxes can be added from Settings with separate IMAP and SMTP endpoints. Non-secret host, port, security-mode, and username fields are submitted through the WebView's typed command; passwords are collected in native macOS secure fields, remain in Rust while Mux verifies both servers, and are then stored in one account-bound Keychain record. IMAP sync uses implicit TLS, capability re-read after login, UID-only search and fetch, and resumable cursors. It is still read-only: archive, read, star, and trash changes are rejected for IMAP accounts rather than pretending to update the server.

Removing an account is a confirmed local action: Mux drops that account's downloaded projection, drafts, queued work, and bound Keychain item. A non-secret durable marker finishes Keychain cleanup after an interruption; it does not delete mail from the provider.

Gmail sends through its API. A generic IMAP account sends through its paired SMTP transport using implicit TLS or STARTTLS plus password authentication (`AUTH PLAIN` or `AUTH LOGIN`). Both paths freeze the same durable MIME snapshot, wait out undo-send, fence the non-idempotent submission, and never automatically retry an ambiguous post-`DATA` result. SMTP acceptance creates the local Sent projection; Mux does not issue IMAP `APPEND`, so a server-side Sent copy appears only when the SMTP service saves one itself. The SMTP path is covered by deterministic wire transcripts and the provider conformance gate, but has not yet been exercised against a live mail host. There is no JMAP, POP, Exchange, or Outlook adapter.

## Keyboard

Single letters act only when nothing else is listening: they are ignored while focus is in an input, editor, button, link, select, or dialog, and `Tab` is never captured. The command chords stay live inside text fields, since search and the palette have to be reachable while typing. `⌘` and `Ctrl` are interchangeable.

| Key | Action |
| --- | --- |
| `j` / `k` | Next / previous conversation |
| `Enter` | Move focus into the reader |
| `g` / `Shift-G` | Go to a folder, in any account or this one |
| `e` | Archive or restore |
| `b` | Snooze |
| `s` | Toggle star |
| `u` | Toggle read state |
| `m` | Move within the conversation's own account |
| `c` | Compose |
| `r` / `a` / `f` | Reply, reply all, forward |
| `⌘F` | Focus search |
| `⌘K` | Command palette |
| `⌘\` | Narrow the sidebar to icons, or widen it |
| `⌘,` | Settings |
| `?` | Show every shortcut |
| `Esc` | Close the topmost dialog, leave the reader, or clear the search |

The shortcut sheet is generated from the same table the dispatcher reads, so it cannot drift. Inside the rich editor the usual formatting shortcuts apply and `⌘K` inserts a validated `http`, `https`, or `mailto` link.

## Search

```text
from:jane@example.com after:2026-08-01 is:unread
subject:"architecture review" has:attachment
(category:Work OR category:Finance) NOT is:starred
has:invite in:all
in:inbox OR in:trash
```

The fields are `from`, `to`, `subject`, `account`, `in`, `label`, `category`, `is`, `has`, `after`, `before`, `date`, `filename`, and `domain`. Input length, token count, nesting, page size, and date parsing are all bounded before anything is compiled to SQL, and values stay bound parameters.

Search normally excludes Trash. Include `in:trash` in the expression to search there. For example, `in:inbox OR in:trash` searches both folders. Snoozed conversations stay out of Inbox and Archive searches until their wake time.

## Verify it

```bash
npm run verify                  # boundary checks, Svelte check, UI tests, Vite build, Rust tests, fmt, clippy
npm run e2e                     # production Svelte components behind strict typed Tauri IPC mocks
npm run test:provider-contract  # offline worker and adapter conformance
npm run benchmark               # 100,000 messages across 50,000 threads in a temporary database
```

`npm run e2e` mounts the real components under jsdom. It renders no macOS window and compares no pixels, so a claim about macOS still needs `npm run build`, a launch, and a look at the running app. The provider contract runs the production worker projector — replay, conflict, cursor crash safety, lease recovery, send uncertainty, batch ceilings — with no network and no account. The benchmark builds and removes its own database, including a populated migration from the oldest released schema and an interrupted-operation recovery, and never touches the application's.

## Storage and credentials

Mailbox projection, pending intent, Mux's own metadata, drafts, and the work journal live in SQLite under the OS application-data directory. Credentials do not: they live in the macOS Keychain, which the login password has already unlocked. Mux therefore has no password of its own and nothing blocks unattended sync.

## Boundary

This is not a production mail client yet. Remote images are blocked until you consent, and an approved one is fetched in Rust and handed to the interface only as a bounded `data:` image. Attachment quarantine and scanning, S/MIME and PGP, Developer ID signing and notarization, and non-macOS builds are all absent. See [Known Limitations](docs/KNOWN_LIMITATIONS.md) for the rest, and [Architecture](docs/ARCHITECTURE.md) for how the pieces fit.
