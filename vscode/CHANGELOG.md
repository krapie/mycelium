# Changelog

## 0.4.0

Automatic approval, undo, new folders and merging folders need `mycelium` CLI 0.7.0. The rest works with older versions.

- **One session list**: the sidebar opens on your sessions, with this project's first and the rest by day. Type in the box above to search them. Titles, tags, folders and summaries match as you type; matches inside conversations are added below. It replaces the search popup and the *This Workspace* and *Recent* views. *Mycelium: Search Sessions* puts the cursor in the box.
- **Search filters**: `agent:codex`, `folder:api`, `#tag`, `when:today`, `when:7d`, `last week`. Sessions with every word rank first, and one-question sessions last.
- **Calendar in the sidebar**: a month below the session list, in the place Folders had. Click a day to see only its sessions, click it again to go back. `when:2026-12-24` in the search box does the same.
- **Status bar instead of Actions**: the window's status bar says whether upkeep is on, what it did today and what needs you. Everything else moved to the `…` menu of the session list. Folders is hidden by default (an existing install keeps showing it until you hide it).
- **Automatic approval**: *Upkeep → Approve everything automatically* files sessions into the suggested folders and updates `KNOWLEDGE.md` without asking. Off by default.
- **See and undo automatic changes**: every change made that way is listed, can be compared with the version before, and can be undone one by one or all at once.
- **Folders for new topics**: when two or more unfiled sessions share a topic no folder covers, upkeep opens a folder for them.
- **Merge One-Session Folders**: folds folders that hold a single session into the folder above. With automatic approval on, upkeep does this for folders it created itself, after a week.
- **Knowledge at the start**: *Start New Agent Session* puts the matching folder's knowledge into the project's `AGENTS.md` without asking, and tells you. Set `mycelium.knowledgeOnStart` to `ask` or `off` to change that.

## 0.3.3

- **Recent by last activity**: a session you resume moves back to the top, and the Recent view and the "n days ago" labels follow its last activity instead of when it started. Needs `mycelium` CLI 0.6.3.

## 0.3.2

- **Background upkeep**: the extension can keep Mycelium's background upkeep running, so new sessions are scanned and summarized on their own and folder suggestions and knowledge updates are ready for you to review. It asks once; change it with `mycelium.autoUpkeep`. A notification tells you when something is waiting. Needs `mycelium` CLI 0.6.2.
- **Daemon status and control**: the *Background upkeep* item shows whether the daemon runs, its process and version, and what is queued. Its menu can restart or turn off the daemon and open its log.
- **Run Everything Now**: one command (top of Actions) for scan, summarize, organize and knowledge, then walks you through what needs your OK.
- New sessions are scanned automatically when the window connects and after an agent terminal closes, even with upkeep off.

## 0.3.0

- **Backlog**: *Add Backlog Item* writes a note to start later; *Start* hands it to an agent as the first prompt, and *Edit* changes it. Backlog pages now show the notes with Start and Edit instead of disabled Resume buttons. Needs `mycelium` CLI 0.5.5.
- **Calendar (experimental)**: a month grid of sessions by day, with the chosen day's sessions underneath (open, resume, hand off). Off by default; enable `mycelium.experimental.calendar`. Needs `mycelium` CLI 0.5.5.
- **Copy Diagnostics**: *Mycelium: Copy Diagnostics* puts the extension's and the CLI's environment report on the clipboard, for bug reports. It also works when the CLI can't be found; the CLI side of the report needs `mycelium` CLI 0.5.5.

## 0.2.4

- **Delete Session**: right-click a session (or use *Delete* on its page) to remove it from Mycelium. The agent's own log is kept and the session isn't captured again. Needs `mycelium` CLI 0.5.4.
- The session page no longer lists *Files changed*.
- **Review Knowledge Updates** can accept everything at once: with more than one update waiting it first offers *Accept all* or *Review one by one*, and each diff has an *Accept all remaining* button.

## 0.2.3

- Summarize, organize and knowledge extraction now find `claude`/`codex` through the login shell's `PATH` when VS Code never received it, like opening a session already did. If the agent really isn't found, the error says `claude not installed` instead of a generic LLM failure. Needs a `mycelium` CLI with this change.

## 0.2.2

First release on the VS Code Marketplace and Open VSX.

- Renamed **Mycelium for VS Code** (the id, `krapie.mycelium-vscode`, is unchanged), with a listing icon and banner.
- The README is now the extension's page: install from the Marketplace (or `.vsix`), and a privacy statement.
- No behavior changes.

## 0.2.1

- Fixed "Mycelium: claude is not installed" for people who have the Claude Code **extension** but no `claude` command on their PATH. The extension ships its own claude, so opening a Claude session in its panel no longer needs the CLI; Claude is also offered under Hand off and Start New Agent in that case. A terminal still needs the CLI, and if neither is available you are told so instead of getting a terminal that prints "command not found". Needs `mycelium` CLI 0.5.1 for this; with 0.5.0 everything else works as before.
- When an agent still isn't found — it lives in a directory only your login shell knows, and VS Code never got your shell's `PATH` — the extension asks the login shell for its directories once and sends them along with the request, so the CLI looks there too (nothing is restarted, so a summarize or organize run in progress is not interrupted). The agent picker does the same whenever any agent is missing, not only when the list is empty.
- A command that fails is now written to **Mycelium: Show Log** (it used to show only in a notification), including what was asked of the CLI.
- A replaced CLI process can no longer fail, or feed output into, requests sent to its successor.

## 0.2.0

- **Claude Code sessions open in the Claude Code panel.** With the Claude Code extension installed, **Resume** on a Claude session reopens that conversation in its own panel (in a window on the session's project), and **Hand off** to Claude or **Start New Agent** → Claude starts a new conversation there, with the handoff prompt in the input box. *Resume in terminal* (context menu, and a button on the session page) keeps the old behavior. `mycelium.claudeCode.openIn` (`auto` / `panel` / `terminal`) chooses; `auto` follows Claude Code's own `claudeCode.useTerminal`. If the panel can't be opened, it falls back to a terminal and says so.

## 0.1.1

- Fixed "can't find the CLI" when it is installed. An editor started from the Dock doesn't always get your shell's PATH, so `mycelium` wasn't found — and even a full path failed, because the script needs `node` on PATH too. The extension now finds the CLI on PATH, in the usual install locations (Homebrew, npm global, nvm, Volta, asdf, `%APPDATA%\npm`) and, as a last resort, through your login shell, and runs it with a PATH that can find `node`.
- A CLI from before `serve` (0.4.x) is now reported as too old; it was shown as "exited (1)".
- New *Mycelium: Show Log* command and a Mycelium output channel that say where the CLI was looked for and what it printed; a missing Node.js has its own message.

## 0.1.0

First release.

- Sidebar with **Actions**, **This Workspace**, **Folders** (drag sessions onto folders) and **Recent**.
- Session page: summary, decisions, to-dos, changed files, lineage; Resume, Hand off, Move, Tags, Summarize.
- Smart organize with a review list; folder knowledge extraction with a diff before saving; review of knowledge updates prepared in the background.
- Resume, Hand off and Start New Agent open their terminal in a window on the session's own project directory.
- A Get Started walkthrough (English and Korean).
- Needs the `mycelium` CLI 0.5.0 or newer; tells you when it is missing or too old.
- Written to work on macOS, Linux and Windows (PowerShell, cmd and POSIX shells). Windows has been tested by unit tests and CI only so far.
