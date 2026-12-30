**[← Back to README](../README.md)**

# Feature Catalog

A complete inventory of Mycelium's user-facing behavior, one entry per distinct capability, as a user story with its entry point, the invariants it enforces, and whether it's covered by `test/`. This is a **living document**: update the coverage marker whenever a test is added or a behavior changes. It exists so that during architecture work, "is this the intended behavior?" has a documented answer instead of relying on tribal memory.

Coverage legend: `[tested]` · `[untested]` · `[partial]` (partially tested).

---

## Capture (`src/scanner.js`)

- **Discover and import sessions.** `scan({ onImport })`. Skips excluded
  (soft-deleted) ids and unchanged files (`_mtimeMs` match). One-time
  migration normalizes stale `source: 'claude-code'` to `'claude'` on
  touch. Drops empty sessions and Mycelium's own meta-calls. On
  re-import, carries forward 13 downstream-owned fields (`extracted`,
  `folder`, `organizedBy`, lineage arrays, suggestion/classification
  bookkeeping, `titleLocked`, `summarizedTurnCount`) so capture never
  clobbers later-stage state. [partial] (`scan()`'s carry-forward,
  skip-unchanged, and empty-session-drop behavior is tested against a
  fake adapter; the real per-adapter `parse()` paths are covered
  separately under Agents/Adapters)
- **Auto-archive an old backlog on first capture.** `scan()` files a
  *newly discovered* session whose last activity (`endedAt`||`startedAt`)
  is older than `config.archiveOlderThanDays` (default 90, `<=0`
  disables) straight into `_archive` instead of New/unfiled, so a heavy
  first scan of thousands of historical sessions doesn't present as
  thousands of things to triage. Lossless (still stored and searchable);
  gated on `!existing` (first import only), `folder==null`, and
  non-human, so it never retroactively moves sessions already sitting in
  New. `_archive` is already hidden from New/Root/calendar and skipped by
  `o`/`a` (`classificationCandidates()` excludes it unless scoped into
  it; `tagAll()` skips it). [tested]
- **Re-apply the archive threshold to the existing backlog.**
  `reevaluateArchive({ days })` (CLI: `mycelium archive reeval [--days N]`).
  `scan()`'s archiving is first-import-only, so changing
  `archiveOlderThanDays` has no retroactive effect on its own; this
  reconciliation pass does. Bidirectional, auto-owned and New/`_archive`
  sessions only: a session now inside the window returns to New, one now
  past it gets archived; human placements and real-folder sessions are
  never touched. `--days` also persists as the new default threshold.
  [tested]
- **Never re-capture Mycelium's own LLM calls.** `purgeMeta()` /
  `isMyceliumMeta()`, matches `META_MARKER` (current) or 7 legacy Korean
  prompt fragments (retroactive only). [tested] (marker path tested;
  legacy Korean-fragment fallback is not)
- **Raw record CRUD.** `loadRaw`/`saveRaw`/`deleteRaw`/`allRaw`.
  `loadRaw` never throws (null on missing/corrupt file). [tested]
- **Look up a session by short id prefix.** `findSession(idOrPrefix)`.
  Exact match wins; unique prefix match; ambiguous returns up to 5
  candidates; zero matches errors. [tested]

## Organize: Folder tree (`src/organize.js`)

- **Create a folder.** `mkdir(folderPath)`. An empty folder gets a `.keep`
  marker so git sync (which doesn't track empty dirs) carries it to other
  machines; `keepEmptyFolders()` backfills older folders at `sync init`.
  [tested]
- **List the full tree** (including empty folders). `listTreeDirs()`.
  `_inbox` excluded (virtual); `_archive` present but hidden from
  default views. [untested]
- **Rename/re-nest a folder.** `renameFolder(oldPath, newPath)`. Rejects
  moving into self or a descendant. Rewrites the `folder` prefix on
  every affected session (`organizedBy` preserved, a structural move,
  not re-filing). **Special-cases case-only renames** on case-insensitive
  filesystems (macOS/Windows) via a temp-name two-step, to avoid deleting
  the source. [tested] (including the case-only-rename branch, no longer
  the highest-risk untested function in the module)
- **Delete a folder.** `deleteFolder(folderPath, { reassignTo })`.
  Sessions reassigned (default `_inbox`), never orphaned. [tested]

## Organize: Manual session mutation (human-owned)

- **Move a session to a folder.** `move(sessionId, folderPath)`. Sets
  `organizedBy: 'human'`, the sticky flag automation always respects,
  and clears any queued `suggestedFolder` so a suggestion computed before
  the move can't move it back (#135). [tested]
- **Edit tags manually.** `tag(sessionId, add, remove)`. Also marks
  human-owned, and records the change in `humanTags` / `humanRemovedTags`
  so auto-tag keeps added tags and never re-adds removed ones (#141).
  [tested]
- **Edit title/summary manually.** `setContent(sessionId, { title, summary })`.
  A non-empty title sets `titleLocked: true`; clearing it to empty
  unlocks it again so auto-tag refills it. Summary always refreshes
  regardless. [tested]
- **Delete a session (Mycelium-only, original log untouched).**
  `deleteSession(sessionId)`. Adds the id to `excluded.txt` (persistent
  tombstone, synced so another machine's scan doesn't re-import it; see
  `excludedIds()` below); sweeps every other session's
  `continuedTo`/`mergedFrom`/`supersededBy`/`splitInto` to remove
  dangling backlinks; returns `touchedIds` for reindexing. [tested]

## Organize: Smart-organize classification workflow (LLM)

- **Get, review, and apply LLM folder placement suggestions.**
  `classificationCandidates`, `summarizeCandidates`, `suggestPlacements`,
  `queueSuggestions`, `pendingSuggestions`, `clearSuggestions`,
  `applyPlacements`. Candidacy is `organizedBy !== 'human'` only, and
  the same check applies to the queue: `pendingSuggestions()` hides a
  human-owned session's stale suggestion and `applyPlacements()` re-checks
  at apply time (#135). `mycelium organize --limit N` bounds a reused
  queue as well as a fresh run.
  Cooldown (`0` for explicit runs, 24h for the daemon) avoids re-asking
  the LLM about an unresolved session every cycle. `summarizeCandidates`
  batches by `concurrency` (default 3, deliberately low, see issue #3
  history) and takes a `limit` too (oldest-first, same as
  `suggestPlacements`), since a large first-time backlog otherwise means
  that many real LLM calls in one call, easily enough to exhaust a
  tighter usage quota mid-run (real report: "session 100% usage" against
  ~70 unfiled sessions). One limit covers a whole organize run, in the
  TUI's `o` and `mycelium organize` alike: `organizeLimit()` (`config.js`;
  `config.json`'s `organizeLimit`, set with `mycelium organize --set-limit
  N`, else `MYCELIUM_SUMMARIZE_BATCH_LIMIT`, else 30) caps the sessions
  summarized, the sessions classified and the queued suggestions shown,
  and `--limit N` overrides it for one CLI run (#167). `organizeBatch()`
  picks that batch once so both phases share it (never more than the limit
  in distinct sessions), never-classified sessions first, then the least
  recently classified, so pressing `o` (or running `organize` again) moves
  on to the next batch instead of re-asking about sessions that found no
  match. A capped run says how many sessions remain. [tested] `suggestPlacements` prefers a folder's `KNOWLEDGE.md` over
  raw summaries, chunks by `batchSize` (25), validates every returned
  folder path (`isSafeFolderPath`), flags `isNew` for folders that don't
  exist yet, and stamps `lastClassifiedAt` on every candidate seen
  **regardless of match outcome** (this is what makes the cooldown
  work). A chunk failure used to discard every other chunk's
  already-computed placements wholesale (`{ok:false}` even when most
  chunks succeeded); fixed to return `{ok:true, placements, error}`
  (partial success) whenever at least one placement came back,
  `{ok:false}` only when nothing useful did. Both functions, plus
  `tagAll` (`learn.js`), now pass `stopAfterConsecutiveFailures` (default
  3) to `mapConcurrent()` (`llm.js`), a circuit breaker that stops
  scheduling new work once that many calls fail in a row (real usage
  exhaustion makes every subsequent call fail identically) instead of
  burning through the rest of a large backlog one doomed subprocess at a
  time. `summarizeCandidates` also returns `lastError`, and the TUI's
  "stopped early" toast names the cause (`llm.js`'s `classifyLlmError`:
  usage limit, needs re-authentication, or the raw last error) rather than
  always blaming the usage limit. Every `complete()` child runs with
  `cwd: os.tmpdir()` so it doesn't load the launch project's
  CLAUDE.md/hooks/MCP, and the daemon's organize/tag/digest/knowledge
  cycles run one tiny `llmPreflight()` call first and skip (logging once
  per outage) when it fails. [partial] (the organize gate is tested; the
  other gates and the child's actual `cwd` are not). A missing agent CLI
  (`spawn claude ENOENT`) is reported as `claude not installed` and stops
  the batch at once (`fatal` in `mapConcurrent()`); the bridge's LLM methods
  (`autotag`, `organizeSuggest`, `knowledgeBuild`) fail fast with that same
  message and accept `extraPath` (login-shell directories) so the VS Code
  extension can retry and find the agent. [tested] Each function reports `stoppedEarly` so callers can distinguish
  "ran out of quota, stop here" from "some unrelated one-off failures."
  Per-candidate/per-chunk progress is written to disk as it completes
  either way, so stopping early never loses prior work. `applyPlacements`
  reuses `move()`. [tested] (`test/organize.test.js`/`test/learn.test.js`
  cover `summarizeCandidates`/`suggestPlacements`/`tagAll` via `llm.js`'s
  `__setTestProvider()` seam, including `limit`, the partial-success
  return shape, and the circuit breaker; `test/llm.test.js` covers
  `mapConcurrent()`'s breaker directly.
  `classificationCandidates`/`queueSuggestions`/`pendingSuggestions`/
  `clearSuggestions`/`applyPlacements`, the non-LLM plumbing, are also
  covered)

## Organize: Lineage (continuation / merge / split)

- **Link a handoff's parent/child sessions.**
  `linkContinuation(childId, parentId)`. No-op if `childId === parentId`;
  dedupes. [tested]
- **Fold a merge/split "product" into a real resumed session.**
  `foldProductIntoSession(productId, newId)`. Prepends the product's
  turns with a `role:'system'` provenance separator, unions
  `filesChanged`, deletes the product (backlink sweep applies).
  [untested]
- **Merge sessions (git-like, reversible).** `mergeSessions(ids, {title})` /
  `unmerge(mergedId)`. Requires 2 or more valid ids; **originals never
  mutated**, only `supersededBy` set; sorted by `startedAt` before
  concatenating; each block gets a `role:'system'` separator turn.
  [tested]

## Learn (`src/learn.js`)

- **Auto-generate title/summary/tags/decisions/todos.**
  `autoTagSession(sessionId, {existingTags})`. An empty session errors,
  no LLM call. Title overwritten **only if `!titleLocked`**. Tags capped
  at 5. `summarizedTurnCount` recorded every run (growth-detection
  baseline). Prompt excerpt is 60% head / 40% tail of a 6000-char cap,
  not a plain truncate. [untested]
- **Retroactive bulk (re-)tagging.**
  `tagAll({force, onProgress, limit, concurrency, stopAfterConsecutiveFailures})`.
  Skip condition is "has summary and hasn't grown since"; a session that
  grew is retagged even without `force`. `limit` caps per-call volume
  (issue #3 history, avoid outlasting the scan interval).
  `stopAfterConsecutiveFailures` (default 3) is the same circuit breaker
  as `organize.js`'s `summarizeCandidates`/`suggestPlacements`, see that
  entry above. [tested] (`test/learn.test.js`)

## Insight: Digests and folder knowledge (`src/insight.js`, `insight/digest.js`, `insight/knowledge.js`)

`insight.js` is a barrel (Phase 3 split, issue #89, same `export * from` pattern as `organize.js`/`daemon.js`): `insight/digest.js` owns `sessionsForPeriod()`/`generateDigest()`, `insight/knowledge.js` owns everything else below, the `d` vs. `k` distinction. `knowledge.js`'s `foldersActiveOn()` imports `sessionsForPeriod` from `digest.js` (a cross-sibling import, same shape as `organize/classify.js` importing from `organize/folders.js`) since it's knowledge-side scoping that happens to reuse the digest feature's day-filter helper. Every existing importer keeps using `'../insight.js'` unchanged.

- **Generate a daily/weekly narrative digest.** `generateDigest({period, date})`.
  ISO week computation (Monday-based, UTC); no sessions for the period
  errors before any LLM call; overwrites any existing digest for that
  key. [untested]
- **Extract, preview, then save folder knowledge.** `buildKnowledgeText(folder)`
  (generate only, no write, split out for the TUI's human-confirm step),
  `writeKnowledgeText(folder, text)`, `extractKnowledge(folder)`
  (generate and write, non-interactive CLI path). Excludes superseded
  sessions from the LLM material. Prompt explicitly forbids meta-report
  phrasing since the output is injected verbatim into AGENTS.md later.
  [untested]
- **List which folders have sessions.** `foldersWithSessions()`. [untested]
- **Knowledge-refresh proposals, staged for review, a separate feature
  from Digest above despite living in the same file.**
  `foldersActiveOn(date)` (filed folders, unfiled/`_inbox` excluded,
  with a session that started that day; shares its day-filter with
  `generateDigest()` via an internal `sessionsForPeriod()` helper,
  purely to avoid a second copy of that filter, the two features are
  otherwise unrelated). `writePendingKnowledgeText(folder, text)` stages
  a proposal at `KNOWLEDGE.pending.md`, next to (not overwriting) the
  real `KNOWLEDGE.md`. `pendingKnowledgeReviews()` lists every folder
  currently carrying one. `promoteKnowledge(folder)` writes it as the
  real `KNOWLEDGE.md` (via `writeKnowledgeText()`) and clears the
  pending file; `dismissPendingKnowledge(folder)` clears it without
  promoting. Either way the folder stops being returned by
  `pendingKnowledgeReviews()`. The pending file's mere existence *is*
  the review queue, no separate store, the same "plain file is the
  state" shape as `organize/classify.js`'s session-level
  `suggestedFolder` queue, just folder-scoped.
  `proposeKnowledgeRefreshes(date, {concurrency, limit})` orchestrates
  the above for every active folder on `date`, skipping one with an
  existing unreviewed proposal; `concurrency`/`limit` default from
  `MYCELIUM_SUMMARIZE_CONCURRENCY`/`MYCELIUM_DIGEST_KNOWLEDGE_LIMIT` so
  every caller shares the same issue-#3 safety ceiling without each
  reimplementing it. Two callers, both wanting identical behavior: the
  TUI's `k` command (`sessions.js`), computing fresh for *today* the
  instant a human presses it (the expected, primary path), and the
  daemon's independent `knowledgeReviewCycle` (below), computing for
  *yesterday* once a day as the fallback for whenever a human didn't.
  Sharing one function rather than each having its own copy is what
  makes "did a human trigger this, or did Mycelium do it overnight"
  produce an identical result either way. [tested]

## Reuse: Context inheritance (`src/reuse.js`)

- **Inherit ancestor-folder knowledge.** `assembleContext(folderPath)`.
  Walks root to leaf, concatenating every ancestor's `KNOWLEDGE.md` that
  exists (missing ones silently skipped). Refuses a `folderPath` with `..`
  segments (`isSafeFolderPath()`, `paths.js`) rather than letting the
  `TREE_DIR` join escape outside it and read an arbitrary file, found via
  CodeRabbit review on #91; the same unguarded join pattern still exists
  in `organize/folders.js`'s folder CRUD and `insight.js`'s KNOWLEDGE.md
  writers, tracked separately (issue #92) rather than fixed here since it
  touches CLI/TUI error-handling contracts in more files than this PR's
  scope. [tested]
- **Inject knowledge into a project's `AGENTS.md`.**
  `injectAgentsMd(targetDir, folderPath)`. **The riskiest write in the
  app: edits a file Mycelium doesn't own**, outside `~/.mycelium`. Only
  touches content between `<!-- mycelium:begin:<folder> -->`/
  `<!-- mycelium:end:<folder> -->` markers, one block per folder rather
  than one per file (issue #90, a directory hosting sessions from two
  different folders, e.g. a monorepo root, used to have the second
  inject silently discard whatever the first folder had already
  written); replaces in place if that folder's own block is present,
  appends a new block (preserving existing content, including any other
  folder's own block) if not; a pre-fix unscoped block is migrated to the
  new format on first inject rather than left orphaned; no-ops if no
  `KNOWLEDGE.md` exists in the ancestor path. The one marker comment
  Mycelium itself writes (not quoted from a `KNOWLEDGE.md`) follows
  `contentLocale()` too. [tested] (repeated-call/no-duplication,
  multi-folder-same-directory, and legacy-block-migration all covered)
- **`CLAUDE.md` bridge, so Claude Code actually sees any of this.**
  `injectAgentsMd()` also unconditionally calls `ensureClaudeBridge(targetDir)`,
  confirmed against Anthropic's own current docs that **Claude Code does
  not read `AGENTS.md` natively** (it only ever auto-loads `CLAUDE.md`),
  so writing `AGENTS.md` alone silently did nothing for a Claude Code
  session. Codex needs no bridge (walks up the tree for `AGENTS.md`,
  plus a global `~/.codex/AGENTS.md`); Kiro treats a root `AGENTS.md` as
  steering context, though a still-open upstream bug
  (`kirodotdev/Kiro#6755`) means it's sometimes listed as loaded without
  actually being read, not something Mycelium can work around from its
  side. OpenCode also needs no bridge: confirmed against opencode.ai's
  own docs and the installed v1.18.20, it reads `AGENTS.md` natively by
  walking up the directory tree, with `CLAUDE.md` only as its own
  lower-priority fallback, not re-verified against any other OpenCode
  release. The bridge is one line (`@AGENTS.md`), idempotent (checks for
  that substring first, so repeat injects never duplicate it), and
  additive, prepended ahead of whatever a real `CLAUDE.md` already has,
  never rewriting it. Unconditional rather than gated on which agent is
  about to launch: cheap and harmless for Codex/Kiro/OpenCode users, and
  covers manual `i`-key inject, which doesn't know the target agent up
  front. [tested] (fresh-create, prepend-without-touching-existing-content,
  and no-duplication-on-repeat all covered in `test/reuse.test.js`, same
  pattern as `AGENTS.md`'s own marker-block tests)
- **Preview what a session would inherit.** `contextForSession(sessionId)`. [tested]
- **Distinct existing working directories a folder's sessions have used.**
  `dirsForFolder(folder)`. Moved here from `tui/launch.js` (which still
  uses it for `n`'s directory picker) so `daemon/cycles.js`'s
  digest-review auto-inject can use it too, without core importing from
  `tui/**`. Filters to directories that still `existsSync()`. [tested]
- **Infer which folder a bare working directory belongs to.**
  `folderForDir(dir)`, the reverse of `dirsForFolder()`: given a
  directory, returns the folder of whichever session most recently
  (`startedAt`) had that `projectDir`/`cwd`, or `null` if none has.
  Excludes `_archive`, same as `classificationCandidates()`/`tagAll()`
  elsewhere. Exists for the Claude Code plugin's `SessionStart` hook (see
  below), which has no TUI to ask "which folder?" the way the `i` key
  does. [tested]

## Handoff (`src/handoff.js`)

- **Generate a cross-agent handoff prompt.** `buildHandoff(sessionId, locale =
  contentLocale())`. Composes original request, summary, files changed
  (capped 30), decisions, todos, last assistant message (capped 600
  chars), inherited knowledge. Every optional section is omitted (not
  blanked) if empty. Follows `config.js`'s `contentLocale()` (AGENTS.md's
  "Human-facing text" convention), this human-facing seed prompt for the
  *next* agent matches whichever locale the user picked instead of
  always coming back Korean. Built entirely from Mycelium's own
  `raw/<id>.json` + `KNOWLEDGE.md`, never the source agent's transcript,
  so unlike `r` (resume) it keeps working even after the source agent has
  pruned its own copy of the session (see
  [`docs/handoff.md`](./handoff.md#outliving-the-source-agents-own-retention)).
  [tested] (inherited `assembleContext()`
  knowledge section itself covered separately under Reuse)

## Backlog (`src/backlog.js`, `src/cli/backlog.js`)

As a user, I can **write down something to work on later, before any agent has run**, file it in a folder like any session, and start it whenever I'm ready, the agent opens seeded with my own notes plus that folder's accumulated knowledge, and the session it produces takes the note's place outright, it inherits the note's folder and title, and the note itself is gone.

- **Write a backlog item.** `createBacklog({title, description, folder})`.
  Stored as an ordinary session record with `kind: 'backlog'` and an empty
  `turns` array; title/description live in `extracted.title`/`.summary`,
  the two fields the list row and `render.js`'s `formatSessionDetail()`
  already display, so it renders like every other session with no
  special-case. `organizedBy: 'human'` (a person filed it deliberately,
  which also keeps `scanner.js`'s auto-archive sweep off it) and
  `titleLocked: true` (the title is the user's own words). Title is
  required, description optional. [tested] (`test/backlog.test.js`)
- **Start it: a seeded launch, like handoff.**
  `buildBacklogSeed(id)` composes the seed prompt from the *current*
  title/description at open time (never stored alongside them, so editing
  either can't leave a stale seed behind), locale-following per AGENTS.md's
  "Human-facing text" convention, exactly like `handoff.js`'s
  `buildHandoff()`. `resume-handoff.js`'s `doOpenBacklog()` passes it to
  `launchAgent()` as the `seed`, and deliberately passes no `parentId`: the
  session is matched to the item at capture time instead (next bullet), and
  doing both would leave a `continuationOf` pointing at a record that no
  longer exists. `markBacklogEntered(id)` stamps `doneAt` when the agent is
  actually launched or its command copied, never when the picker is opened
  and cancelled, so an item whose command is already out there, but which
  hasn't produced a session yet, reads as started instead of untouched.
  [tested] (`test/backlog.test.js`, `test/e2e/backlog-e2e.test.js`)
- **The session REPLACES the item, on whichever scan captures it.**
  `buildBacklogSeed()` stamps the item's id into the prompt itself
  (`schema.js`'s `backlogSeedMarker()`, an HTML comment at the end of the
  seed), the only signal that survives a command copied into a terminal
  Mycelium never sees, and `scanner.js`'s `consumeBacklogItem()` redeems it
  at capture: the session takes over the item's folder (as a `'human'`
  placement, since a person filed it there) and the title the human wrote
  (`titleLocked`, so auto-tagging can't overwrite it), and the item's own
  record is deleted. One row, not a note and a session shadowing each other,
  same reasoning as `organize.js`'s `foldProductIntoSession()` for a
  merge/split product, and nothing is lost: the note's full text IS that
  session's first prompt. Every user turn is searched, not just the first
  (agents prepend synthetic user-role turns of their own, see `schema.js`'s
  `SYNTHETIC_TURN`, which allows `_` so `<ide_selection>` counts), and on every import rather than only the first, since
  the item's own existence is the real gate. `scan()` returns
  `consumedBacklog` so callers that reindex precisely (`launch.js`) drop
  those rows from the index. The parent's own file is deleted only AFTER
  `neutral`'s write succeeds (same ordering as `foldProductIntoSession()`'s
  `saveRaw(target)` before `deleteSession(product)`), deleting it first
  would risk losing the item's only record to a crash between the two
  writes, before the session meant to replace it ever reached disk.
  [tested] (`test/backlog.test.js`)
- **Reopening an already-started item asks first.** An item whose command
  was printed/copied but never captured (see the invariant above) stays open
  to retry on purpose, but `resume-handoff.js`'s `doOpenBacklog()` used to
  let a second `r` fire silently, seeding a second command for the same
  item when only whichever session gets captured first can actually consume
  it. Now a `doneAt` item confirms before opening again rather than being
  blocked outright, which would break the legitimate retry case (a lost
  clipboard, a closed terminal). [tested] (`test/e2e/backlog-e2e.test.js`)
- **A source-less record never renders as "null".** A backlog item has no
  `source`, which `theme.js`'s `sourceLabel()` used to hand straight back:
  the detail panel printed `이어받음: null #1234abcd` for a session started
  from an item, and the sessions list's sort-by-agent comparator threw on
  `null.localeCompare()`. `sourceLabel(null)` is now `'backlog'` (same
  not-localized treatment as the `merged` pseudo-source) with `C.fox` as its
  accent, and `render.js`'s continuation links go through the same
  `refLabel()` every other lineage reference already used. [tested]
  (`test/theme.test.js`, `test/render.test.js`, `test/e2e/backlog-e2e.test.js`)
- **Invariant: an item that is still listed is still waiting.**
  Nothing filters backlog rows out of the sessions list, `listBacklog()`,
  or `mycelium backlog list`: an item leaves only by being consumed by the
  session it started. One marked started but never actually run stays put on
  purpose, it is the only record of that intent, and "copy command" can
  hand out a command nobody ever pastes. [tested] (`test/backlog.test.js`)
- **Invariant: the LLM paths refuse a note instead of treating it as an
  empty session.** The transcript-shaped ones (`learn.js`'s
  `autoTagSession`, `split.js`) would overwrite the user's own words with
  a guess; the summary-shaped ones (`insight/digest.js`,
  `insight/knowledge.js`) would mistake queued intent for work that
  happened. `organize/lineage.js`'s `mergeSessions()` refuses too (folding
  away a note nobody has worked on would silently drop it). `tagAll()`
  filters them out up front rather than spending a failure per item, which
  could otherwise trip `stopAfterConsecutiveFailures` and kill the rest of
  a daemon cycle. [tested] (`test/backlog.test.js`)
- **Find it.** `schema.js`'s `searchableText()` now leads with
  `extracted.title`, for a backlog item it's the only text there is
  besides the description, and for a captured session it's the phrase
  someone is most likely to search by. `cli/find.js`'s `list`/`search`
  print `[backlog]` in place of the agent name and fall back to the title,
  since there's no first user turn to preview. [tested]
  (`test/backlog.test.js`)
- **CLI.** `mycelium backlog add "<title>" [--desc D] [--folder F]`,
  `backlog list [--folder f]`, `backlog open <id|prefix>
  [--agent a] [--dir D] [--copy]`. `open` prints the `cd <dir> && <bin>
  ...` line (the CLI's equivalent of the TUI's "copy command", since
  there's no interactive picker here) and injects the folder's knowledge
  into the target dir's AGENTS.md first, same as the TUI. The session it
  starts replaces the item on the next scan, through the same seed marker
  the TUI's "copy command" path relies on; until then the item stays listed
  with its started mark, since a printed command nobody pasted must not make
  the note vanish. [untested]
- **TUI.** `b` on the Folders or Sessions panel writes an item into the
  folder being browsed (title prompt, then optional description; Esc on
  the title abandons, Esc on the description just leaves it empty),
  folder-scoped like `n`, and unfiled when written from `Root`. A
  `[Backlog]` badge replaces the agent hashtag (no agent has been chosen
  yet) and dims to `[Opened]` once started. `r`/detail-`Enter`/the action
  palette all route to `doOpenBacklog()`; the palette drops handoff/split
  for a note, since there's nothing to hand off or split. `e` edits title
  *and* description for a backlog item (both are the user's own text and
  both seed the agent), unlike a captured session whose summary stays
  AI-generated. [tested] (`test/e2e/backlog-e2e.test.js`)

## Clip (`src/clip.js`, `src/cli/clip.js`)

As a user, I can **pin part of a captured conversation — one answer, or a short run of turns — and keep it verbatim**, without copying it out of Mycelium, and have it count as "this mattered" the next time the folder's knowledge is drafted.

- **Pin turns.** `createClip({sessionId, from, to, note})` — 1-based, inclusive turn range (the numbers `mycelium clip add <session>` prints). Stored in its own `clips/<id>.json`, not as a session `kind` like backlog: a clip is a piece *of* a session, so as session rows it would crowd the list and need an `isBacklog()`-style guard in every summary/digest/classify path. Rejects an out-of-range range, a missing session, and a backlog item (no conversation). [tested] (`test/clip.test.js`)
- **Survives its source.** The pinned turns are copied, not referenced by index, so deleting/merging/splitting the session never empties a clip. `clipFolder()` follows the session's *current* folder while it exists (moving a session with `m` carries its clips) and falls back to the folder it had when pinned. `listClips({folder, sessionId})` scopes like `listBacklog()`. [tested] (`test/clip.test.js`)
- **Reflected by knowledge drafting.** `insight/knowledge.js`'s `buildKnowledgeText()` appends the folder subtree's clips to the prompt as must-reflect material (each capped at 2000 chars), locale-following like the rest of the prompt; a folder with no clips gets the prompt unchanged. Covers `w` and the `k` review queue, which share that function. [tested] (`test/clip.test.js`)
- **TUI `p`.** From the sessions list or detail: the detail panel shows no transcript, so turns are picked from a `multiSelectList` (`p` inside it previews a turn in full); a contiguous run becomes one clip, gaps start another, then an optional note. The detail panel lists a session's clips under its lineage links, escaped so code braces aren't parsed as blessed tags. Also in the `.` action palette. [tested] (`test/e2e/clip-e2e.test.js`)
- **Browse them: `Backlog` and `Clips` under New.** Two fixed entries right under `New` in the folders panel (`sessions.js`'s `reloadFolders()`), keyed by Symbols so no real folder name can collide. Selecting one sets `state.view` (`'backlog'`/`'clips'`) and leaves `state.folder` at Root's `undefined` — deliberately a separate field, so every folder-scoped action (`b`/`w`/`c`/`i`, folder `a`/`e`/`m`/`x`) never sees a fake folder; `isRealFolder()` excludes the Symbols too. Backlog = the store-wide list filtered to `kind: 'backlog'`, counted via `index-db.js`'s `backlogCount()` (not an `allRaw()` walk on every redraw). Clips = `listClips()` shaped as rows (`clipRow()`, `kind: 'clip'`); `currentRow()` returns nothing on a clip row, so session actions bound to the same keys are no-ops there, and clip rows get their own detail-`Enter` (jump to the source session in its folder; Root if it's archived), `y` (copy), `x` (delete clip). `formatClipDetail()` (`render.js`) shows the full pinned text, escaped. `/` matches clip text/note directly (clips aren't in the FTS index). [tested] (`test/e2e/clip-e2e.test.js`)
- **CLI.** `mycelium clip add <session> [--turn N[-M]] [--note T]` (no `--turn` prints the numbered turns), `clip list [--folder f] [--session s]`, `clip show <clip>`, `clip rm <clip>`, `clip note <clip> T`; ids take an 8-char prefix. [tested] (`test/clip.test.js`)
- **Pin from inside a conversation: `clip add --here [--last N]`.** `here.js`'s `resolveHere()` takes the session id the agent exports to its tool shells, named by an adapter's optional `sessionEnv` (Claude Code: `CLAUDE_CODE_SESSION_ID`, kiro-cli: `KIRO_SESSION_ID`, Codex: `CODEX_THREAD_ID`, read from codex 0.162's binary but not yet seen at runtime; when several are set because one agent was started from another's shell, the newest transcript, the inner agent's, wins); with none it fails and asks for the id instead of guessing from cwd + recency, which would pick the wrong conversation whenever two are open in one project. It scans first (the session is usually not captured yet), then `lastTurnsRange()` picks the last N turns ending at the newest assistant turn, so a trailing user turn (the pin request itself) is never what's pinned; `--here` without `--turn`/`--last` means `--last 1`. `--list [N]` prints the N newest answers instead, one per question (`recentAnswers()`: only the last assistant turn before the next user turn, since an agent narrates between tool calls and those fragments would crowd the list), each with its turn number and the question it followed. The agent commands (`src/agent-commands/`: Claude Code `/clip`, kiro-cli `@clip` prompt, Codex `$clip` skill, each taking `[N | pick] [note]`) all list first and then pin by an explicit `--turn` from that list, so whatever the model says before running anything can never become "the last answer"; `pick` shows the list and waits for the user's choice. Claude Code lists through `!` expansion, before the model replies, where its request isn't a turn; kiro and Codex run the list themselves and pass `--skip-request`, which ends it before the newest user turn, the request itself. A `--here --turn` into a session already captured skips the scan (turns only append, so a listed number still means the same turn; the scan is most of the command's time). Codex 0.163 has skills, no `~/.codex/prompts`, and its sandbox needs `~/.mycelium` in `sandbox_workspace_write.writable_roots`. The Codex skill is untested end to end. [tested] (`test/clip.test.js`, `test/here.test.js`, `test/adapters.test.js`)

## Split (`src/split.js`)

- **Propose and apply LLM topic-boundary splits.**
  `suggestSplitBoundaries(sessionId)` (propose only) / `applySplit(sessionId, ranges)`
  (commit reviewed subset). Refuses sessions with fewer than 4 turns.
  Every turn included in the prompt (indices must stay trustworthy for
  slicing), each truncated to 300 chars. Ranges validated (integer,
  in-bounds) before trusting. Pieces inherit `cwd`/`projectDir`/dates/
  `folder` from the original and are marked `organizedBy: 'human'`;
  **original is never hidden** (`splitInto` is informational only,
  unlike merge's hiding via `supersededBy`). [partial] (`applySplit`'s
  slicing/range-validation/piece-metadata is tested; `suggestSplitBoundaries`
  itself calls `complete()` and still needs mocked-LLM tests)
- **Undo a split.** `unsplit(originalId)`. Only removes pieces whose
  `splitFrom === originalId` (defensive check). [tested]

## Cleanup (`src/cleanup.js`)

- **Prune empty folders.** `pruneEmptyFolders()`. `_inbox`/`_archive`
  always protected. [tested]
- **Bulk-delete `_archive`.** `clearArchive()`. [tested]
- **Rebuild the sqlite index from scratch.** `rebuildIndex()`. [tested]
- **One-shot safe tidy** (purge meta, prune folders, reindex). `tidy()`. [tested]
- **Full destructive reset.** `resetStore()`. Deletes `~/.mycelium`
  entirely (irreversible; original agent logs untouched). [tested]

## Setup (`src/setup.js`, `src/cli/setup.js`)

As a user, I can **install the `/clip` command into whichever agent CLIs I actually have**, and re-run it after upgrading Mycelium without losing the edits I made to those files.

- **Install per agent, declared by the adapter.** `planSetup()` walks `ADAPTERS` and uses each one's optional `commandInstall` (`{dir, files, note?}`, documented in `base.js` alongside `sessionEnv`) — so adding an agent stays "one adapter file plus one command file", with no install path hardcoded here. An adapter without the field (`opencode`) is skipped; an agent whose `bin` isn't on PATH is planned but never written, reusing `agents.js`'s `which()` rather than a second notion of "installed". `dir` reads an env override (`CLAUDE_COMMANDS_DIR`, `KIRO_PROMPTS_DIR`, `CODEX_SKILLS_DIR`) like the adapters' session roots, which is what lets tests run without writing into a real `~/.claude`. [tested] (`test/setup.test.js`)
- **Re-runnable, and never clobbers an edit.** Each installed file carries one `<!-- mycelium:command <name> sha=<hash of the body> -->` line — the same self-describing-marker trick `reuse.js` uses for its AGENTS.md block, for the same reason: on disk, a file we wrote, a file the user has since edited, and a file that was never ours are otherwise indistinguishable. Status is one of `install`, `update` (ours, unmodified, shipped copy changed), `current`, `modified` or `foreign`; `applySetup()` writes only the first two, re-checking each file right before its write (so one created or edited after planning is left alone) and replacing it via a temp file and rename. The marker is inserted *after* YAML frontmatter, since Claude Code and Kiro both require the `---` block to open the file. [tested] (`test/setup.test.js`)
- **`--dry-run` prints the same table.** One summary either way, with only the verb tense differing, so what a real run will do is exactly what was previewed. Any `--dry-run`, even with a stray word after it, is a preview. [tested] (`test/setup.test.js`)
- **Won't widen a sandbox for you.** Codex's sandbox denies writes outside the workspace, so `$clip` can't reach the store until `~/.mycelium` is in `sandbox_workspace_write.writable_roots`. That's the one `commandInstall.note`: `setup` prints the TOML to paste (path escaped for TOML) and applies nothing, because moving a security boundary is the user's decision. It prints on every run for an installed Codex, not only the run that wrote the skill, since `doctor` sends people back here. Detecting that it's still missing belongs to `doctor`, which reads only the active `[sandbox_workspace_write]` table, compares whole paths, and says so separately when the config can't be read. [tested] (`test/setup.test.js`, `test/doctor.test.js`)

## Diagnostics (`src/doctor.js`, `src/cli/doctor.js`)

- **Report the environment for a bug report.** `mycelium doctor [--json]` prints versions, platform, shell, the PATH the process really has, where each agent CLI/`git`/`ssh` resolve (`whichPath()`, the lookup `which()` uses), the LLM provider's binary, store state and sync remote; the home directory is printed as `~`. The bridge's `doctor` method returns the same data (honouring `extraPath`) so the VS Code *Copy Diagnostics* command can add the editor's side. [tested] (`test/doctor.test.js`)
- **Report whether each agent command is in place.** The same `planSetup()` the `setup` command runs, passed `doctor`'s own PATH lookup so "installed" means one thing in both, plus whether Codex's sandbox still excludes the store. Reported only — `doctor` never installs or edits anything. [tested] (`test/doctor.test.js`)

## Daemon / Background Upkeep (`src/daemon.js`)

- **Automatic scan/organize/digest/knowledge-review cycles.** `runDaemon({log})`
  equals `scanCycle` + `smartOrganizeCycle` + `digestCycle` +
  `knowledgeReviewCycle`. **Reentrancy guards**
  (`scanRunning`/`organizeRunning`) prevent overlapping ticks, the
  direct fix for the historical "20+ concurrent LLM processes" incident
  (issue #3). `smartOrganizeCycle` also refuses to run while a
  suggestion batch is already queued/unreviewed. `digestCycle`/
  `knowledgeReviewCycle` each run at most once per local calendar day,
  always for **yesterday**, two genuinely independent cycles (own
  `lastDigestDay`/`lastKnowledgeReviewDay` gates), not one calling the
  other; see the dedicated entry below for why Knowledge Review isn't
  digest-coupled. Auto-apply vs. queue-for-review branches on
  `config.autoApproveSmartOrganize` (default `false`). Every cadence and
  limit is env-tunable (`MYCELIUM_SCAN_MS`, `MYCELIUM_SMART_ORGANIZE_MS`,
  `_LIMIT`, `_COOLDOWN_MS`, `MYCELIUM_TAG_BATCH_LIMIT`,
  `MYCELIUM_SUMMARIZE_CONCURRENCY`, `MYCELIUM_DIGEST_KNOWLEDGE_LIMIT`).
  [partial] (`scanCycle`/`smartOrganizeCycle` themselves still untested;
  `digestCycle`/`knowledgeReviewCycle`'s own first-run orchestration is
  covered in `test/daemon-cycles.test.js`, detailed per-folder scenario
  coverage lives in `test/insight.test.js` against
  `proposeKnowledgeRefreshes()` directly)
- **`knowledgeReviewCycle` is independent of Digest, the daemon-side
  fallback for the TUI's `k` command.** `knowledgeReviewCycle(log)` calls
  `insight.js`'s `proposeKnowledgeRefreshes(yesterday)`, the exact same
  function `k` calls for *today* the moment a human presses it (see the
  TUI Sessions panel entry below), so whichever one actually ran
  produces an identical result. Deliberately a *separate* cycle and gate
  from `digestCycle`, not called from or calling it: an earlier version
  of this feature stapled the knowledge-proposal step onto `digestCycle`
  itself, which broke the moment a human manually generated *today's*
  digest via `n` (see Insight's own digestReader entry above), a path
  that never went through `digestCycle` at all, so the manual and
  automatic paths silently produced different results despite being "the
  same trigger, sort of." Splitting them, and moving the shared logic to
  `insight.js`, called identically by both, fixed that for good. [tested]
  (`test/daemon-cycles.test.js`)
- **Run upkeep inside the TUI process (no separate daemon).**
  `startTuiRoutine()`. Replaced an earlier detached-process design that
  kept running stale code across restarts. Opt out via
  `MYCELIUM_NO_AUTOSTART`. [untested]
- **Explicit detached daemon** (`mycelium daemon --detach`/`--stop`).
  `spawnDetachedDaemon()`/`stopDetachedDaemon()`. Idempotent via pidfile
  and liveness check. The started version is recorded in `daemon.version`;
  `--detach` replaces a daemon on a different (or untracked) version
  instead of reporting "already running". [partial]
  (`test/daemon-process.test.js`; the real spawn is faked via a `kill` seam)
- **A detached daemon survives a CLI update (#203).** `runDaemon()`'s
  `onUpgrade` checks `package.json` on disk every minute (two consecutive polls must agree); on a version
  change the standalone daemon starts a replacement
  (`handOverToFreshDaemon()`) and exits. A daemon that doesn't own the
  pidfile (launchd/systemd) just exits for its supervisor to restart. An
  unreadable `package.json` mid-reinstall counts as "no change". `mycelium
  doctor` shows a stale daemon. [partial] (`test/daemon-process.test.js`,
  `test/doctor.test.js`; the timer wiring itself is untested)

## Sync (`src/sync.js`, `src/sync/{git,merge,cycle}.js`, `src/cli/sync.js`)

**Experimental.** As a user, I can **use one store from several machines** (a laptop and a home server), so sessions, backlog items, folders and knowledge captured on either show up on both. See [`docs/sync.md`](./sync.md).

- **Three modes, one-way by default.** `syncMode()`: `push` (the default
  for `sync init`) sends this machine's store to its own branch
  `machines/<name>` on the remote and never fetches, so it holds only what
  it captured and can't conflict; `collect` (`--collect`, the central
  machine) does the two-way pass and also merges every `machines/*` branch
  (`collectPushed()`); `two-way` (`--two-way`, and what setups from before
  modes existed are treated as) merges `main` both ways. `mycelium sync
  mode [m]` shows/changes it. A pushing machine always runs its own LLM
  upkeep (`isLlmWorker()`) since nothing else will summarize it. [tested]
  (`test/sync.test.js`)
- **Sessions deleted on a pushing machine are kept on the collecting one.**
  `collectPushed()` restores any `raw/` file a pusher's merge would delete
  and keeps a file the pusher deleted but the collector edited; only
  `raw/`; folder renames and removals still follow the pusher. `mycelium sync
  deletes propagate` (`config.sync.propagateDeletes`) turns this off; two-way
  machines always propagate deletes. [tested] (`test/sync.test.js`)
- **Set up.** `mycelium sync host <path>` (`createHostRepo()`: a bare git
  repo) and `mycelium sync init <git-url> [--collect|--two-way] [--worker]` (`initRepo()`: turns
  `HOME` into a working copy, writes `.gitignore` for machine-local files
  (`db/`, `config.json`, daemon files) and `.gitattributes` routing each
  file kind to a merge driver, stamps `host` on pre-existing records, then
  runs the first sync, which for a two-way/collect machine merges the two
  existing stores with `--allow-unrelated-histories`). [tested]
  (`test/sync.test.js`)
- **One sync pass.** `syncOnce()`: commit local changes as this machine →
  fetch → merge → push (one retry if another machine pushed in between) →
  reindex exactly the `raw/` files the merge changed
  (`reindexOne`/`removeFromIndex`). Guarded by `sync.lock` (stale after
  10 min) since the TUI and a detached daemon can both run. Delete-vs-edit
  conflicts resolve to the deletion (paths read with `status -z`, since a
  folder name with a space or Korean letters is quoted otherwise); anything
  else left unresolved aborts the merge and keeps this machine's copy for
  the next pass. A commit that can't be made is returned as the pass's
  error rather than skipped: sync commits ignore the user's signing config
  and pre-commit hooks. ssh runs in batch mode and askpass helpers are
  emptied, so background sync never prompts; `fetch`/`push` get a deadline
  (`MYCELIUM_SYNC_TIMEOUT_MS`, 2 min) so a stalled one can't hold the lock.
  `git()` runs in the store, so it only trusts `execFile`'s `ENOENT` as "no
  git" once that directory exists — the same error means a missing cwd, and
  `hasGit()` (which `sync init` calls before `initRepo()` creates the store)
  deliberately runs outside it, so a machine that has never scanned isn't
  told to reinstall a git it has. [tested] (`test/sync.test.js`)
- **Field-level merge of session records.** `mergeSession(base, ours,
  theirs)`, invoked by git as `mycelium sync merge-driver session`: a
  field only one side changed comes from that side; when both changed,
  capture fields come from the longer transcript, `extracted` from the
  summary covering more turns, placement from a human over automation
  (else newer `updatedAt`), lineage/hand-edited tag arrays are unioned,
  and a locked human title always survives. Drivers are re-registered
  before every pass because they embed absolute node/cli paths. [tested]
  (`test/sync-merge.test.js`)
- **Knowledge conflicts become review proposals.** The `knowledge` driver
  keeps this machine's `KNOWLEDGE.md` and parks the other one, written as
  `KNOWLEDGE.pending.md` after the merge so it shows up in `k`. Digests and
  pending files take the other side's version. [tested] (`test/sync.test.js`)
- **One machine per shared store runs LLM upkeep.** `isLlmWorker()`: on a
  two-way/collect machine, `smartOrganizeCycle`/`digestCycle`/
  `knowledgeReviewCycle` and scan-time tagging run only where `--worker`
  (or `mycelium sync worker on`) is set; the worker also tags sessions that
  arrive through sync. Manual keys work everywhere. [tested]
  (`test/sync.test.js`)
- **Background sync.** `syncCycle()` in `daemon/cycles.js`: at start
  (before the first scan) and every `MYCELIUM_SYNC_MS` (2 min); the TUI
  reloads its view when sessions arrive (`startTuiRoutine()`'s
  `onSynced`). Off until `sync init`, and under `MYCELIUM_DEMO_MODE`.
  [untested]
- **Tell the machines apart.** `data.machines()` (`src/tui/data.js`) is
  `{ thisMachine, hosts }` only when sync is on *and* the index holds more
  than one `host` (`listHosts()`, from the index's `host` column), otherwise
  no machine UI appears. Then: an `@machine` badge on Sessions rows and
  Calendar day-list rows (dim for this machine, highlighted for others),
  a `Machine:` line in `formatSessionDetail()`, `Shift+H` to filter the
  Sessions list to one machine (client-side, like sorting; changing it
  drops the multi-selection, which is store-wide), and `mycelium
  list [--host m]`. An index built before the `host` column existed is
  rebuilt once when the column is first added. [partial]
  (`test/index-host.test.js`, `test/render.test.js`, `test/sync.test.js`,
  `test/e2e/machines-e2e.test.js` for the Sessions badge, `Shift+H` and the
  selection; the Calendar badge is untested)
- **Continue another machine's session here.** `localDirFor(session)` and
  `isFromOtherMachine(session)` (`src/agents.js`): `r` on a session whose
  `host` is another machine says where it was started and offers handoff;
  handoff's default dir goes through `config.pathMap` (`mycelium sync
  map <from> <to>`) and is dropped if it still doesn't exist here, instead
  of offering to create the other machine's path. [partial]
  (`localDirFor` tested in `test/sync.test.js`; the TUI prompt is not)

## Agents / Adapters (`src/agents.js`, `src/adapters/*`)

- **See which agent CLIs are installed.** `which(cmd)`. PATH scan. [untested]
- **Resolve the right binary/args to resume a session.**
  `binFor(source)`/`resumeArgsFor(source, id)`. Falls back to
  `claude`/`['--resume', id]` for an unrecognized source. [untested]
- **Check whether the source agent still has this session before resuming
  it.** `sourceSessionExists(source, id)` (`src/scanner.js`, despite living
  next to the resume helpers conceptually, reuses each adapter's own
  `listSessions()` rather than a new per-adapter method). `r` / detail-Enter
  → "Open here" (`resume-handoff.js`'s `doResume()`) call this first: if the
  source agent has pruned its own copy (Claude Code's default retention
  window, etc., see `docs/handoff.md`), resuming would otherwise shell out
  and fail with the real CLI's own error. Offers a choice instead:
  continue via Handoff (which never depended on that file, see `h` below)
  or try resuming anyway (the check is a listing, not a guarantee).
  Defaults to `true` (assume it exists) for an unregistered source or a
  `listSessions()` failure, and skips the real check entirely under
  `MYCELIUM_DEMO_MODE` (same guard `scan()` uses, a mock session's id was
  never really captured by any real adapter, so unguarded it would always
  read as "expired"). [tested]
- **Resolve the correct working directory to resume in.**
  `workDirFor(session)`. Prefers `projectDir` over `cwd`; `null` if
  neither path still exists on disk. [untested]
- **Get a copy-pasteable resume command.** `resumeCommandLine(session)`.
  Checks the binary is installed, shell-quotes safely. [untested]
- **Adapter contract** (`src/adapters/base.js`, registry in `index.js`):
  every adapter exports `name` (== session `source`), `label`, `bin`,
  `newArgs`, `resumeArgs`, `listSessions()`, `parse(ref)`. [tested]
- **Claude Code adapter.** Parses `~/.claude/projects/*/*.jsonl`,
  recovers `projectDir` from the encoded folder name, tool activity as
  prose-only summaries (never raw payloads). Drops Claude Code's own
  slash-command bookkeeping (`isMeta` entries, `<local-command-caveat>`,
  `<command-name>`, `<local-command-stdout>` wrappers) so a freshly
  launched session isn't captured titled `<local-command-caveat>`;
  `scan()` reparses stored records that still carry it once, deleting
  noise-only ones (returned as `removed`). [partial] (parse tested,
  corrupt-line resilience and `filesChanged` regex not directly tested)
- **Codex adapter.** Parses `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`: Codex 0.16x's `event_msg` `item_completed` `UserMessage`/`AgentMessage` items, or the older `user_message`/`agent_message` events when a file has none of the new ones. A subagent's own rollout (`session_meta.source.subagent`, e.g. the `auto_review` guardian, whose answers are JSON verdicts) parses to no turns, so it is never captured.
  [partial] (both formats and the subagent skip tested; `session_meta` id-override case not tested)
- **Kiro adapter.** Unions 4 on-disk formats: the kiro-cli 2.3x session store (`~/.kiro/sessions/<workspace hash>/<session id>/session.json` + `messages.jsonl`, `listStoreSessions()`, the only one a current kiro-cli writes; `Reasoning` entries are thinking, not turns), SQLite v1/v2, and the JSONL sidecar; v2 opened `readOnly: true` (never mutates the user's real DB). Session directories are named both `sess_<uuid>` and `cli_<uuid>_<suffix>`, so any non-dot directory with a `messages.jsonl` counts. [partial] (the session store and the JSONL fallback are tested; the SQLite v1/v2 paths are untested)
- **OpenCode adapter.** Reads `~/.local/share/opencode/opencode.db`
  (SQLite, `XDG_DATA_HOME`-aware, `OPENCODE_SQLITE_DB` override), opened
  `readOnly: true` (never mutates the user's real DB); joins
  `session`/`message`/`part` tables, tool activity as prose-only
  summaries (never raw tool output or payloads). [partial] (`parse()`
  tested against a constructed SQLite fixture; `listSessions()`'s live
  default-DB-path resolution is untested, matching the same gap already
  noted for Kiro's SQLite paths)

## Config & Paths (`src/config.js`, `src/paths.js`)

- **Persisted preferences with safe defaults.** `loadConfig()`/`saveConfig()`.
  Merges `{...DEFAULTS, ...parsed}` (new defaults auto-backfill old
  files); corrupt JSON falls back to pure `DEFAULTS`, never throws. [tested]
- **One overridable data home.** `HOME`/`RAW_DIR`/etc., `ensureDirs()`. [tested]
- **A stable name for this machine.** `machineName()`. Short hostname,
  persisted to `config.json` on first use so it doesn't drift when the
  network renames the host. `scan()` stamps it as `host` on what it captures
  (and on a local record that lost it), backlog/merge/split creation does
  too; `saveRaw()` only stamps `updatedAt`, since a later editor can't know
  where a record came from. Sync's merge never changes a record's host.
  [tested] (`test/config.test.js`,
  `test/scanner.test.js`)
- **Rename a machine.** `mycelium sync name <name>` / `sync init --name`
  (`renameMachine()`, `src/sync/machine.js`): relabels this machine's
  sessions (`host`), writes the config, reindexes, then syncs. A one-way
  machine's remote branch moves with the name: the old one is recorded in
  `config.sync.staleBranches` and deleted after the new push succeeds
  (retried until it does), and the sync fetch prunes it. The collecting
  machine and two-way machines take the new name through a normal 3-way
  merge (the pusher's branch history is unchanged, so the old name is the
  common ancestor). Refuses an invalid name or one another machine's
  sessions already carry; idempotent, relabeling before and after the
  config write so an interrupted run or a racing daemon is mended by
  rerunning. [tested] (`test/sync.test.js`)
- **Deleted-session list that syncs.** `excludedIds()`/`addExcludedId()`.
  One id per line in `excluded.txt` (merged by git's `union` driver), not
  `config.json`, which is machine-local. An older `config.excludedSessionIds`
  list moves over on first read. [tested] (`test/config.test.js`)

## Index / Search (`src/index-db.js`)

- **Sqlite index rebuildable from raw files.** `reindex()` (full) /
  `reindexOne`/`reindexMany` (incremental) / `removeFromIndex()`. Schema
  migrations are additive `ALTER TABLE` (only `"duplicate column"`
  errors swallowed). [partial] (exercised transitively via
  `cleanup.test.js`, not directly)
- **List/filter sessions.** `listSessions({folder, date, includeSuperseded})`.
  Same 3-way folder-scope contract as elsewhere (undefined = all, null =
  unfiled, string = subtree); date matches `ended_at` falling back to
  `started_at` (last-activity, not creation). Rows without a text query are ordered by that
  same last-activity time (`COALESCE(ended_at, started_at)` DESC), so resuming
  an old session moves it back to the top; text-search results keep relevance order. The TUI's date sorts, `mycelium find`
  and the VS Code lists use the same basis. [tested]
- **Full-text + tag + folder search.** `search(...)`. FTS5, bm25-ranked
  when a text query is given; tag filter is AND; query tokens
  individually quoted to survive punctuation/Korean text. [tested]
  (punctuation-safety asserted via "doesn't throw"; Korean-text
  tokenizing specifically not exercised)
- **Folder/calendar counts.** `folderCounts()`/`sessionCountsByDay(month)`.
  Both exclude superseded sessions; day grouping uses the same
  last-activity basis as `listSessions`'s date filter. [tested]
- **List all tags with usage counts.** `listTags()`. [tested]

## LLM Provider (`src/llm.js`)

- **Run prompts through the user's own CLI subscription** (no separate
  API key). `complete(prompt, {timeoutMs})`. Prepends `META_MARKER` (the
  signal `scanner.js` filters back out); provider selectable via
  `MYCELIUM_LLM`; `windowsHide: true` (issue #3); default 4-minute
  timeout, SIGTERM on expiry. [partial] (the `__setTestProvider()`
  injection seam itself is tested; the real `claude`/`codex` spawn path
  is not, by design)
- **Normalize Claude/Codex's different stdout shapes.** `extractText(stdout)`.
  Tries Claude's `{result}` JSON, falls back to scanning Codex JSONL for
  the last `agent_message` (both the `msg.type` and `payload.type` event
  shapes), falls back to raw trimmed text. Pure function, zero mocking
  needed. [tested]
- **Parse a JSON reply out of prose/code-fences.** `parseJsonReply(text)`.
  Extracts a ```` ```json ``` ```` fence if present, else finds first
  `{`/last `}`; returns `null` (never throws) on failure. **Known edge
  case**: text after the JSON containing its own braces mis-slices and
  returns `null` instead of the real object, pinned as a regression
  test, not yet fixed. Pure function, zero mocking needed. [tested]
- **Bounded concurrency + optional circuit breaker for LLM-bound batches.**
  `mapConcurrent(items, concurrency, worker, {stopAfterConsecutiveFailures})`.
  The one place every LLM-bound batch caller (`summarizeCandidates`,
  `suggestPlacements`, `tagAll`, the TUI's multi-select auto-tag) gets
  its "how many `claude`/`codex` subprocesses at once" behavior from
  (issue #3). Returns `{results, stoppedEarly}` (changed from a bare
  `results` array; no caller read the return value before this, so the
  shape change is invisible to all of them). `stopAfterConsecutiveFailures`,
  when passed, requires `worker` to return `{ok}` and stops scheduling
  new items once that many fail in a row (a success resets the count);
  omitted (every pre-existing caller), `worker`'s return value isn't
  inspected at all, a pure no-op, unchanged behavior. Deliberately not
  string-matching a specific vendor error message (fragile, differs
  between `claude`/`codex`, changes across CLI versions): a run of
  consecutive failures, regardless of cause, is itself the signal a real
  usage-limit exhaustion is happening. [tested] (`test/llm.test.js`)

## CLI (`src/cli.js`, a dispatch table only; the real implementation lives in `src/cli/*.js`), see [`docs/cli.md`](./cli.md) for the full command reference

`src/cli.js`'s `main()` is dispatch only, parse argv, look up the command in a `COMMANDS` table, call the matching handler, mirroring `organize.js`/`daemon.js`'s own barrel+siblings pattern. Each command's real implementation lives in its own `src/cli/*.js` sibling, grouped the same way `printHelp()`'s own output groups them: `capture.js` (scan/reindex/archive), `organize.js` (organize/mkdir/mv/tag/unmerge/unsplit), `learn.js` (autotag/digest/knowledge), `reuse.js` (context/inject/handoff/resume), `find.js` (search/list/tags), `cleanup.js` (cleanup), `run.js` (daemon/demo/lang), plus a shared `util.js` (`fail`/`parseFlags`) and `help.js` (the unrecognized-command usage text). Every command funnels errors through one `fail(msg)` (`console.error` + `exit 1`) except the unrecognized-command branch, which does its own `process.exit(cmd?1:0)`, a latent dead-code oddity (unreachable `exit(0)` since the no-command case is handled earlier and launches the TUI instead). `cleanup archive` is equally destructive to `cleanup reset` but has no `--yes` confirmation gate, a real safety inconsistency worth fixing. `printHelp()`'s usage text follows `contentLocale()` (`mycelium lang`), English by default, with one maintained Korean version alongside it (tested in `cli-dispatch.test.js`); several other commands' output strings are still hardcoded Korean, independent of `mycelium lang`, worth a decision before assuming the rest of the CLI is localized. Most of the 25+ subcommands' argument-parsing/routing/output-formatting layer is now exercised directly (`test/cli.test.js`, spawning the real binary, `node src/cli.js <args>`, against an isolated `MYCELIUM_HOME` per test), the underlying module functions they call were already tested where noted above; this closes the gap in the dispatch layer itself. `test/cli-dispatch.test.js` covers the same dispatch table from the module-split side (built alongside the `cli.js` → `src/cli/*.js` extraction, see that file's own comment) and adds one scenario `cli.test.js` doesn't: `scan`'s `MYCELIUM_DEMO_MODE=1` guard asserting an exact `scanned 0, imported 0, skipped 0, failed 0` (`cli.test.js`'s own `scan` test runs against the real, unguarded adapters instead, asserting only the output's shape). One real, unavoidable gap remains: LLM-dependent branches (`autotag`'s actual tagging call, `organize`'s actual classification when nothing's pre-queued, `digest`, `knowledge`'s actual extraction) aren't covered this way, `__setTestProvider()` (`llm.js`) is an in-process-only seam that doesn't survive a spawned subprocess boundary, so only their argument-validation/empty-store early-exit paths are covered here (verified to return before ever reaching `complete()`); the LLM-invoking branches themselves are covered at the module level instead (`learn.test.js`/`organize.test.js`/`insight.test.js`, via the mock provider). `resume --exec`, a bare `daemon` invocation (foreground, blocks), `daemon --detach`, and `demo` are also excluded, they spawn/exec a real process, block in a foreground loop, or launch an interactive TUI (`daemon --stop` is tested, since it does neither). [partial] (`test/cli.test.js`, `test/cli-dispatch.test.js`)

- **`--version` / `-v` / `-V`.** Prints `mycelium v<version>` and exits
  0, reading `src/version.js`'s `VERSION` (parsed once from
  `package.json` via a `file:` URL relative to that module, so it
  resolves correctly through symlinks regardless of install method: npm
  global, Homebrew, or a `npm link` dev checkout). Checked ahead of both
  the `!cmd`/`tui` TUI-launch branch and the switch's `default`
  fallthrough, unlike `--help` (documented above/in the Homebrew
  formula's own comments as falling into that `default` branch and
  exiting 1); this is a real, intentionally-handled flag. Same `VERSION`
  constant is shown right-aligned in the main TUI's statusbar
  (`app.js`'s `setStatus()`, same `{|}` right-align fill token
  `setHeader()` already uses for its own right-side counts), visible on
  every screen, not just the `?` help modal, and not locale-branched in
  `i18n.js` since a product name plus semver reads the same in `en`/`ko`.
  [tested] (`test/cli-version.test.js` spawns the real bin for all three
  flag forms; `test/version.test.js` covers `VERSION` itself)

## Editor bridge (`src/bridge.js`, `src/cli/serve.js`) and VS Code extension (`vscode/`), see [`docs/vscode.md`](./vscode.md)

- **Drive the store over JSON-RPC.** `mycelium serve --stdio` reads one JSON-RPC 2.0 request per line and answers on stdout, running requests one at a time in arrival order. `console.log`/`warn`/`info` are redirected to stderr first, so a stray log line from any module can't corrupt a response. Errors from the underlying `{ ok: false, error }` results become JSON-RPC errors (-32000); unknown methods -32601, bad JSON -32700. A notification (no id) gets no reply. [tested] (`test/bridge.test.js`, including a real spawned process whose stdout must be pure JSON)
- **Bridge methods only map onto existing functions.** `folders`/`sessions`/`detail`/`tags`/`scan`/`mkdir`/`move`/`tag`/`delete`/`agents`/`resumeCommand`/`newCommand`/`handoff`/`dirsForFolder`/`context`/`inject`/`doctor`; no store logic lives in the bridge. `move`/`mkdir` reject unsafe folder paths (`isSafeFolderPath`), `resumeCommand` refuses merge/split products and sessions the agent no longer has (same as `mycelium resume`), `detail` omits `turns`. [partial] (folders/sessions/detail/move/tag/delete/mkdir/handoff covered; `resumeCommand`/`newCommand`/`inject`/`agents` not yet)
- **Bridge LLM steps.** `autotag` (ids, or whatever lacks a summary up to `limit`), `organizeSuggest` → `organizeApply`, `knowledgeBuild` → `knowledgeSave`, `knowledgePending`/`Promote`/`Dismiss`, and `cancel` (`killInFlight()`). These three long ones (`LONG`) run outside serve.js's one-at-a-time queue and report `progress` notifications tagged with the caller's token. Results are applied to the record as it is when the LLM call returns, not as it was when it started, so a move, tag or delete made in between is kept (`autoTagSession()`, `suggestPlacements()`). `organizeSuggest` shares `reviewablePlacements()` with `mycelium organize`, so both bound and order the work the same way. [tested] (`test/bridge-llm.test.js`, with a fake LLM provider; progress lines over a real pipe are covered by the client tests, not by an LLM run)
- **Background upkeep from the editor.** The extension runs the same cadence as the TUI by starting the detached daemon: bridge `upkeepStatus` (running, pid, version, and how many folder suggestions and knowledge proposals are queued), `upkeepStart` (`spawnDetachedDaemon()`, idempotent and version-replacing) and `upkeepStop`. `knowledgePropose` runs `proposeKnowledgeRefreshes(date)`, the call behind the TUI's `k`. `mycelium.autoUpkeep` (`ask`/`on`/`off`) decides whether the daemon is started; `ask` asks once. With upkeep off the extension still scans (no LLM) on connect and after an agent terminal it opened closes, but not while the daemon runs, since the daemon already scans. A CLI without these methods ("unknown method") means manual mode with an update hint. *Run Everything Now* chains scan, summarize, organize and knowledge, then reviews the results. [partial] (`test/bridge-llm.test.js` covers the bridge methods; `vscode/test/upkeep.test.js` covers the start/ask decision, queue count and status bar entries (`vscode/src/status-bar.js`); starting the real daemon and the notifications need a running editor)
- **Let upkeep approve its own work.** `approveQueued()` (`src/daemon/cycles.js`) applies queued folder suggestions when `autoApproveSmartOrganize` is set and queued knowledge updates when `autoApproveKnowledge` is set, at the start of the smart-organize and knowledge cycles (before the once-a-day gate) and right after new proposals are staged. Human-placed sessions are never moved and unsafe folder paths are dropped. Bridge `upkeepAutoApprove({ on })` sets both and applies the current queue; `upkeepApplyQueued` applies it without touching the setting; `upkeepStatus` reports `autoApprove`. In the editor it is a switch in the *Background upkeep* menu, and *Run Everything Now* skips its reviews while it is on. [partial] (`test/daemon-cycles.test.js`, `test/bridge-llm.test.js`; the menu and *Run Everything Now* need a running editor)
- **Find a session from the sidebar.** The *Sessions* view (`vscode/src/search-view.js`, `search-html.js`) lists this project's latest sessions, then the rest by day; once something is typed, each keystroke is answered from the list held in memory and the bridge's full-text hits are appended below, so rows already shown don't move. Filters are applied in the extension (`vscode/src/query.js`), so they work with any CLI. Rows carry the tree's element in `data-vscode-context`, so the right-click menu runs the same commands. `mycelium.search` focuses the box. [partial] (`vscode/test/search.test.js`; keyboard, focus and the menu need a running editor)
- **Search with filters, best matches first.** `parseQuery()` (`src/query.js`, mirrored in `vscode/src/query.js`) takes `agent:`, `folder:`, `#tag` and `when:` out of the text for every `search()` caller (TUI, CLI, bridge). Sessions with every word come before those with some, and one-exchange sessions (`turns` column) after the rest of their group. Snippets, which were nearly all of a search's time, are built for the first 40 rows only. [tested] (`test/query.test.js`)
- **Open a folder for a new topic.** `suggestNewFolders()` (`src/organize/classify.js`) runs in `smartOrganizeCycle()` after `suggestPlacements()` and looks at the unfiled sessions it left over together, one LLM call, only when that run added one. The code, not the prompt, enforces at least two sessions per folder, a safe path of at most three levels, no reserved `_` name and no name that exists already (ignoring case). With automatic approval on, `withoutLoneNewFolders()` also drops a per-session suggestion that would open a folder for one unfiled session. Applied moves are logged as `created` and can be undone. [tested] (`test/new-folders.test.js`)
- **Undo what upkeep applied.** `src/history.js` keeps an append-only, machine-local log (`local/history.jsonl`) of every automatic placement, folder merge and knowledge update, with the replaced `KNOWLEDGE.md` written before the new one. `undoHistory()` refuses when the current state is no longer what was applied. An undone session is human-placed; knowledge undone today is not auto-approved again that day. Bridge `autoHistory`/`autoHistoryDiff`/`autoUndo`, and `appliedToday` in `upkeepStatus`. [tested] (`test/history.test.js`; the picker needs a running editor)
- **Merge one-session folders.** `smallFolders()` finds nested folders with one session, no subfolder and no knowledge; `foldFolder()` moves the session up without touching `organizedBy`. `tidyFolders()` does it unattended only for folders upkeep filed itself, a week later (`MYCELIUM_FOLD_AFTER_MS`) and only with `autoApproveSmartOrganize`; bridge `smallFolders`/`foldFolders` on request for the rest. [tested] (`test/history.test.js`)
- **Give a new session what earlier ones learned.** *Start New Agent Session* injects the chosen folder's knowledge, or that of the folder most of the directory's sessions are filed in (`mainFolder()`), into `AGENTS.md`; `mycelium.knowledgeOnStart` is `auto`, `ask` or `off`. [partial] (the folder choice is tested in `vscode/test/search.test.js`; the flow needs a running editor)
- **Filter sessions by working directory.** The index records the directory a session ran in (`work_dir`); `listSessions({ dir })` / bridge `sessions({ dir })` match that directory and anything below it (not a sibling sharing a string prefix). An index from before the column is rebuilt once. [tested] (`test/index-workdir.test.js`, `test/bridge.test.js`)
- **Start a session in the window of its own project.** Resume / Hand off / New Agent open their terminal, or, for Claude sessions, the Claude Code panel (next entry), in a window on the session's directory (or here, if this window's folders already contain or sit inside it). The request is a file in `~/.mycelium-vscode-launch/` that the target window's extension claims by deleting it, the sender waits for that, and falls back to starting here (with a note) if nobody does within ~15s. Requests older than two minutes are dropped; two windows on one project can't both take one. `mycelium.openSessionIn: thisWindow` opts out. [partial] (`vscode/test/launch.test.js` covers relatedness, claiming, staleness and atomicity; opening the windows themselves needs a running editor)
- **Know when the CLI is missing or too old.** A CLI from before `serve` prints its help and exits 0 without answering; the client reports that as `OLD_CLI` ("needs 0.5.0 or newer"), as does a `hello` older than `MIN_CLI`. Both show an upgrade welcome view instead of an empty sidebar. [tested] (`vscode/test/client.test.js`, `shell.test.js`)
- **Find the CLI without trusting the editor's environment.** An editor started from the Dock can lack the shell's PATH, so `mycelium` was "not found" and even a full path failed (`#!/usr/bin/env node`). The extension looks on PATH, in the usual install locations (Homebrew, npm global, nvm/Volta/asdf, `%APPDATA%\\npm`), then asks the login shell once (its own 15s limit, cached), and runs the CLI with a PATH that starts with the CLI's directory. A missing node is reported as `NO_NODE`, a 0.4.x CLI (help on stdout, exit 1) as too old, and the child's stderr is kept in the error and in the Mycelium output channel (*Show Log*). [tested] (`vscode/test/cli-path.test.js`, `client.test.js`; checked against the real CLI under `env -i PATH=/usr/bin:/bin`)
- **Run on Windows.** `which()` splits PATH on `;` and tries PATHEXT there; the client spawns the CLI through a shell on win32; terminals get `bin`/`args`/`cwd` (never a POSIX command line) and the receiving window quotes them for its own shell (bash/zsh, PowerShell; a `cmd` terminal gets only harmless words, anything else, such as a handoff prompt, runs that terminal in PowerShell instead, since cmd has no safe quoting and PowerShell's typographic quotes are doubled too). [partial] (every rule is unit-tested with an injected platform; the CI vscode job also runs on a Windows runner, but no one has driven a real Windows editor yet)
- **Open Claude sessions in the Claude Code panel.** With the Claude Code extension installed, Resume on a Claude session (an id Claude Code recorded, not a merge/split product or backlog note), Hand off to Claude and Start New Agent → Claude run `claude-vscode.primaryEditor.open(sessionId?, prompt?)` instead of starting a terminal: the same entry point as its `vscode://anthropic.claude-code/open` URI, after activating that extension. The prompt is put in the input box, not sent. It needs no `claude` on PATH, Claude Code ships its own binary, so `resumeCommand`/`newCommand` take `allowMissingBin` (answering with `binMissing` instead of refusing) and `agents` takes `all` (every agent with `onPath`); a launch that has neither a usable panel nor the CLI says so instead of opening a terminal that can't run it (the terminal fallback after a failed panel exists only when the CLI's binary does). When the CLI says an agent "is not installed", or the agent picker finds any agent off PATH, the extension asks the login shell for its PATH once (cached) and repeats the request with those directories as `extraPath`, the bridge's `agents`, `resumeCommand` and `newCommand` look there too, without restarting the CLI, so requests in flight are untouched; every failed command is written to the Mycelium output channel. A launch always carries its command line too, so a failure (no extension, command missing, bad id) falls back to a terminal with a notice. `mycelium.claudeCode.openIn` (`auto` follows `claudeCode.useTerminal`); the panel finds a session only through its project, so it opens in the project's window like terminals do, and in any other window (`thisWindow`, or no answer from the project's window) a terminal is used instead. The sending window always attaches the request for an eligible session; the window that runs it applies its own extension and settings checks, and says so if `panel` was asked for by name but the extension isn't there. [partial] (decisions, request format and the open/fallback sequence are tested against a stand-in editor; not driven in a real editor with Claude Code)
- **Publish the extension to the VS Code Marketplace and Open VSX.** Pushing a `vscode-v<version>` tag builds the `.vsix`, attaches it to a GitHub Release, and two independent jobs publish that same file to each registry: the Marketplace through trusted publishing (OIDC, no stored token), Open VSX with the `OVSX_PAT` secret (skipped if unset). *Run workflow* with a tag retries without duplicating a version. Pre-releases stay pre-releases. [untested] (workflow YAML is validated and the `.vsix` builds; the first run on GitHub is the test)
- **Delete a session from the editor.** Right-click a session (multi-select works) → *Delete Session*, or *Delete* on its page, after a modal confirmation. The bridge's `delete` calls `deleteSession()`: only Mycelium's record is removed, the agent's own log stays, and the id goes on the shared exclude list (`excluded.txt`) so a rescan won't re-capture it. Neighbours' lineage links to a deleted session are cleared and re-indexed with it, and a batch that fails part-way still refreshes what was already deleted (bridge and tree). An open session page for a deleted session closes. A CLI from before `delete` answers "method not found", shown as an error. [partial] (`test/bridge.test.js` covers the method, the exclude list, lineage cleanup, the index and the error cases; `vscode/test/panel-html.test.js` covers the button; the confirmation and tree refresh need a running editor and are verified manually)
- **Write, edit and start a backlog item from the editor.** Bridge `backlogAdd` (title required, optional notes and folder), `backlogUpdate` (title/notes of a backlog item only) and `backlogOpen` (the `mycelium backlog open` steps: best-effort AGENTS.md injection for the item's folder, the seed with its marker, `doneAt` stamped; returns the command plus the `prompt`). In the editor: *Add Backlog Item* (Actions, quick menu, folder menu), then *Start* / *Edit* on the item's page or tree row; Claude gets the note in the Claude Code panel's input box, other agents get it as argv in a terminal. A second start of an item that already has `doneAt` asks first. A CLI from before these methods answers "unknown method", shown as an update hint. [partial] (`test/bridge.test.js` covers the three methods; `vscode/test/panel-html.test.js` covers the page; the prompts, picker and terminal need a running editor and are verified manually)
- **Pick a day in the sidebar.** The *Calendar* view (`vscode/src/calendar-view.js`, `calendar-view-html.js`) shares `monthGrid()` with the calendar tab and counts the rows the session list already holds, by local day of last activity. A day has no list of its own: it is written into the search box as `when:YYYY-MM-DD`, and the marked day is read back from the box. Works with any CLI. [tested] (`vscode/test/calendar-view.test.js`; focus and layout need a running editor)
- **Browse sessions by day in the editor (experimental).** Bridge `calendar({year, month})` returns `{ year, month, counts }` (day of month → sessions, by last activity, `_archive` excluded; same `sessionCountsByDay()` the TUI's Calendar tab uses; a bad month/year is an error). With `mycelium.experimental.calendar` on, *Open Calendar* shows a webview with a Sunday-first month grid (shade by count: 1-2, 3-5, 6+), the selected day's sessions under it (`sessions({date})`) and Open / Resume / Hand off per row (merged/split rows can only be handed off, backlog rows only opened). Previous/next month and *Today* buttons; arrow keys move the selected day, with one tab stop in the grid (roving tabindex). Counts redraw on every refresh. The page follows the theme; strings are English/Korean. [partial] (`test/bridge.test.js` covers `calendar`; `vscode/test/calendar-html.test.js` covers the grid, shading, selection, rows, language and markup-escaping; the panel's messaging and keyboard focus need a running editor and are verified manually)
- **Browse and reuse from the editor sidebar.** Views for sessions (with search), the calendar and, hidden by default, folders; a *Setup* view takes their place while there is no usable CLI; a themed session page with Resume / Hand off / Move / Tags / Summarize, drag-and-drop filing, smart organize with a tick-list review, folder knowledge extraction with a diff before saving, search, injecting into AGENTS.md, and a Get Started walkthrough. Refreshes when files under `raw/` change. [partial] (`vscode/test/` covers the RPC client, progress matching, the session-page HTML, including that session text can't inject markup, and the time/grouping helpers; the views and commands need a running editor and are verified manually)

## TUI: App shell (`src/tui/app.js`, `index.js`)

- **Quit confirm** (`q`/`Ctrl-C`). Two-press confirm, guarded by an
  overridable `app.quitGuard` (the tutorial takes it over during its own
  run). [untested]
- **First-run onboarding prompt.** Offers the interactive tutorial or a
  static overview; `config.onboarded` set on first answer either way.
  `runTui()`'s call to `daemon.js`'s `startTuiRoutine()` (real background
  `scanCycle()`, unawaited) is deliberately deferred until onboarding
  actually concludes (tutorial completed/declined, or not a first launch
  at all). A real bug in v0.1.0 called it unconditionally before this
  check, so it raced the tutorial's own mock-session seeding on a brand
  new install and could show real `~/.claude`/`~/.codex`/`~/.kiro`/
  OpenCode session titles mixed into what's supposed to be an isolated
  tutorial. [untested]
- **Onboarding-tutorial completion drops back to Sessions even if the
  human ended on the Calendar tab.** The `!cfg.onboarded` branch's
  `startTutorial()` callback resets the real cockpit via
  `sessionsView()`'s own `api.resetToRoot()` rather than a second
  `app.show()`/mount (see that method's own comment for why remounting
  is unsafe here). A real bug: if `v` was pressed during the tutorial and
  never toggled back before the final step's `q`, the old
  `resetToRoot()` only reset Sessions' own state; Calendar's boxes
  (`sessions.js`'s `calTab`) stayed active and visible, but
  `resetToRoot()`'s own `foldersBox.focus()` yanked blessed's real
  keyboard focus onto the still-hidden Sessions panel underneath. Every
  subsequent keypress was delivered to that invisible widget, nothing on
  screen responded, which read as stuck on Calendar with a modal that
  wouldn't close (the same root cause, not two separate symptoms).
  Fixed by having `resetToRoot()` mirror `showSessionsTab()`'s own
  tab-exit steps (deactivate `calTab`, show Sessions' three panels,
  `updateHeader()`) before its existing reset, whenever
  `activeTab === 'calendar'`. [tested] (`test/e2e/demo-e2e.test.js`'s
  "resetToRoot() while still on the Calendar tab..." asserts
  `app.body.children`'s real hidden state and `screen.focused` land back
  on the now-visible Folders panel, not a hidden one; confirmed to fail
  without the fix)
- **Post-mount notification.** Pending-suggestion toast takes priority
  over the pending-knowledge-review toast, which takes priority over the
  unfiled-backlog hint. Below `FIRST_SCAN_MODAL_THRESHOLD` (20) unfiled
  sessions, that last one is the original lightweight
  `sessions.unfiledHint` toast; at or above it, `notifyPostMount()`
  promotes to `firstScanModal()` (`widgets/viewers.js`) instead, since a
  real first scan can mean minutes of classification once `o` is
  pressed, a spinner-only toast undersells it. Guidance: press `o`, it
  takes real time for a backlog this size, feel free to switch away and
  come back to review, plus a tip pointing at the existing `Space`
  (multi-select) and `x` (delete) keys as a way to shrink the backlog
  before organizing, framed as fewer sessions meaning fewer LLM calls
  (no new mechanism, both keys already exist and work at Root scope
  across the whole unfiled list). Gated on `config.json`'s
  `firstScanModalShown` so it only ever shows once, ever, even across
  restarts. [partial] (`test/e2e/onboarding-e2e.test.js` covers
  `firstScanModal()` itself: content, Enter/Escape dismiss, `onDismiss`
  firing; `notifyPostMount()`'s own threshold/gating branch that decides
  when to show it is untested, verify manually)
- **Post-mount notification re-evaluates itself once the first real scan
  actually lands.** `startTuiRoutine()`'s own `scanCycle()` is
  fire-and-forget (see above). On a genuinely fresh store, a
  `startTuiRoutine()` call site that mounted `sessionsView()` and called
  `notifyPostMount()` before that first scan had imported anything used
  to read 0 sessions, with the `firstScanModal()` threshold check never
  clearing that launch, a real bug confirmed via VHS against a genuinely
  empty `~/.mycelium`. Fixed with `startTuiRoutine(onFirstScanDone)`
  (threaded through `daemon/process.js` to `daemon/cycles.js`'s
  `runDaemon()`, fired once, right after the first `scanCycle()`).
  `tui/index.js`'s shared `startUpkeepAndRecheck(getApi)` helper wraps
  this (`getApi()?.reloadAll()` plus a second `notifyPostMount()` call
  once real data exists) and is used at all three of `runTui()`'s
  `startTuiRoutine()` call sites (accepted-tour, declined-tour,
  already-onboarded). A follow-up fix moved the `onScanned` hook into
  `scanCycle()` itself (`daemon/cycles.js`), firing right after
  `reindex()` and before `tagAll()` starts, because the first version
  waited for `scanCycle()`'s full body including `tagAll()`, up to
  `TAG_BATCH_LIMIT` (20) real LLM calls, so the modal's numbers and the
  sessions view's own header/folders/list disagreed for that whole
  window. `tui/index.js` also gained a belt-and-suspenders explicit
  `api.reloadAll()` alongside its existing immediate `notifyPostMount()`
  call. [tested] (`daemon-cycles.test.js` covers `runDaemon()`'s
  `onFirstScanDone` firing exactly once and the `onScanned` hook firing
  while `tagAll()`'s own call is still pending; the `tui/index.js` wiring
  verified manually via VHS at all three call sites)
- **Real progress bar for the two smart-organize phases.**
  `app.startProgressBar(label)`. Sibling to `startSpinner()`, same
  `{update(current, total), stop()}` shape, backed by a real
  `blessed.progressbar` (`.setProgress(percent)`) instead of an
  animated-but-fake spinner frame. `sessions.js`'s `runSmartOrganize()`
  swaps its two `startSpinner` calls (summarize phase, placement phase)
  to this; both already track a true total up front, exactly what a
  filling bar needs and a spinner can't show. Other `startSpinner`
  callers (`w`, `k`, merge/split summarize) are untouched, they don't
  have a meaningful total. [partial] (`test/e2e/onboarding-e2e.test.js`
  covers `app.startProgressBar()` itself: real `.filled` percentage,
  label text, stop() hiding it; the `runSmartOrganize()` call sites are
  exercised indirectly by demo-e2e.test.js's `o` steps, which only
  assert the resulting review modal opens, not the bar's fill)
- **Shared toast (`startSpinner()`/`startProgressBar()`) is
  reference-counted, not last-write-wins.** Both share one `busyWidgets`
  counter; a real bug found in production had each `stop()` call
  `toast.hide()` (or `progressBox.hide()`) unconditionally, regardless of
  whether the other widget-type's own call was still active. Two
  overlapping `startSpinner()` calls meant whichever finished first hid
  the toast for both, reading as "the modal closed early" while the
  other's real work kept running. Fixed with a shared
  `hideToastIfIdle()` helper both `stop()` methods call, only actually
  hiding `toast` once `busyWidgets` reaches 0. [tested] (`test/e2e/
  spinner-toast-e2e.test.js`, two overlapping spinners, the common
  single-spinner case, and spinner+progress-bar sharing the counter)
  **Follow-up fix, same investigation, the actual dominant cause.** A
  real (non-mocked) solo merge, no second spinner involved, showed the
  "Summarizing…" toast invisible for the entire real duration of a
  `claude` call. Root cause: `neo-blessed`'s own
  `Message.prototype.display()` schedules an internal `setTimeout` that
  hides the toast unconditionally once its `seconds` argument elapses,
  and never clears that timeout on any later call. Fixed by having
  `tick()` (already running every 120ms) call `toast.show()` on every
  frame, decisively overriding any stale hide within 120ms; the earlier
  `rearm` workaround was removed as no longer needed. [tested] (existing
  `spinner-toast-e2e.test.js` cases pass unchanged; manually re-verified
  via a real, non-mocked merge, the toast now stays visible continuously
  for the operation's whole real duration)
- **Claude Code VS Code extension context blocks stay out of previews.** The
  claude adapter strips `<ide_selection>`/`<ide_opened_file>`/
  `<ide_diagnostics>`/`<system-reminder>` blocks from user turns (keeping the
  prompt that follows) and drops `[Request interrupted by user…]` turns;
  stored records holding them are re-parsed once. [tested]
- **Forked Claude Code conversations link to their parent.** The VS Code
  extension's "Fork conversation" copies a transcript with no pointer back, so
  `scan()` (`linkForks`) groups claude records by cwd + startedAt + first real
  user turn, picks the parent (fewest " (fork)" title suffixes, then earliest
  file birthtime), and sets `continuationOf` plus `forkPoint` (shared-prefix
  turn count) on the rest; previews and summarizer excerpts use only the turns
  after `forkPoint` (`schema.js`'s `ownTurns`). The `custom-title` entry shape
  is assumed (`customTitle`), not verified against a real fork. [tested]
- **In-flight LLM subprocesses are killed on quit, not orphaned.**
  `llm.js`'s `complete()` had no `detached` flag and nothing tracked its
  spawned child beyond the local Promise closure. `app.js`'s `quit()`
  (`screen.destroy(); process.exit(code);`, shared by both the `q` key
  and `Ctrl+C`) is unconditional and synchronous, so any
  `claude`/`codex` subprocess still running at quit time kept running as
  an orphan after mycelium itself had exited: real API quota consumed,
  an eventual write to `raw/<id>.json` with nothing left alive to show
  for it. Reported as "sessions still running even after exiting
  mycelium." Fixed with an `inFlight` `Set` (`llm.js`) every
  `complete()` call adds itself to on spawn and removes itself from on
  `close`/`error`, plus `killInFlight()`, a best-effort `SIGTERM` to
  everything currently tracked, not awaited. `app.js`'s `quit()` calls it
  before `process.exit()`. [tested] (`llm.test.js`, using test-only
  `__trackChildForTest()`/`__inFlightCountForTest()` seams; the real
  spawn path always targets the real `claude`/`codex` binaries, and
  `_testProvider` bypasses `spawn()` entirely, so neither can exercise
  real child tracking, the wiring inside `complete()` itself is left to
  code review)

## TUI: Detail rendering (`src/tui/render.js`)

- **Shared session-detail formatter.** `formatSessionDetail(n)`. Title,
  source/date/folder, tags, summary bullets (falls back to
  first-user-turn preview when unsummarized), decisions/todos,
  continuation/merge/split lineage links (`?` placeholder when a linked
  session isn't in the store). One implementation, used by both the
  Sessions panel and the Calendar tab's detail panel.
  `splitSentences(text)`, sentence-boundary split for the summary
  bullets, no blessed dependency. [tested]
- **Full session id, shown here now instead of the list** (issue
  [#57](https://github.com/krapie/mycelium/issues/57)). The Sessions
  list row used to carry a truncated `#<8-char>` badge
  (`sessions.js`'s `reloadList()`), rarely what you're scanning a list
  for, and it crowded the row's right-hand metadata cluster. Removed
  from the list entirely; `formatSessionDetail()` now prints the
  session's own id **in full** right under the source/date/folder line,
  the id wasn't shown anywhere in the TUI before this, needed for
  `mycelium resume <id>`/`mycelium context <id>` or filing a bug report.
  [tested] (`test/render.test.js` asserts the full id string, not a
  sliced prefix)

## TUI: Folders panel (`src/tui/views/sessions.js`)

Live preview on navigate; `a` new subfolder; `e` rename (blocked on Root/New); `m` move/re-nest; `x` delete (sessions reassigned to New, not deleted); `w` extract KNOWLEDGE.md (shared with Sessions panel: async LLM generate, dismiss toast, `confirmText` preview, conditional write, the canonical preview-then-confirm pattern reused by `i` too). [untested]

- **Navigating onto a folder whose sibling shares its leaf name no
  longer relocates the cursor to that sibling.** A real bug: two folders
  under different parents with the same leaf (e.g. `cases/CW` and
  `projects/CW`) render byte-identical rows in `reloadFolders()`
  whenever neither is the current one. `previewFolder()`'s live-preview
  calls `reloadFolders()` then `setItems()` on every up/down keystroke,
  and neo-blessed's own `List.prototype.setItems()` tries to keep the
  cursor on "the same item" across that full replacement by matching the
  previously selected row's rendered text against the new items array, a
  content match, not an index one. The instant the cursor moved onto one
  of two identically-rendered same-leaf folders, that heuristic could
  match the old text against the other one and silently relocate the
  real selection there. Fixed by capturing the intended index before
  `setItems()` and re-asserting it right after, unconditionally
  overriding blessed's own guess. [tested] (`test/e2e/folders-panel-e2e.test.js`,
  confirmed to fail on `main` before the fix, reproducing the exact
  cases/CW to projects/CW relocation, plus a real rename proving only
  the intended folder is ever affected)

## TUI: Sessions panel (`src/tui/views/sessions.js`, `sessions-actions.js`)

Navigation (Enter/→ drill in, Esc/← back), multi-select (`Space`, `*` select-scoped-all), `Shift+O` cycle sort, `Shift+T` pick sort directly (see below), `Shift+M` merge (2+ selected, git-like), `Shift+S` LLM split-review (multi-select, all ranges pre-checked, same default as `o`'s multi-select), `/` search, `v` toggle Calendar tab (co-hosted screen, `activeTab`-guarded key scoping, the largest architectural coordination point in the file), `s` scan, `o` smart-organize (largest/most stateful handler: cached-vs-fresh branch, two sequential LLM phases, toast-dismiss race, multi-select review, always-clear-queue-on-close), `?` help, `g` re-show onboarding, `m`/`t` move/tag, `x` delete (sweeps backlinks across all targets), `n` launch new agent (open-here-or-copy choice, see below), `r` resume (falls back straight to Handoff for a merge/split product with no real id to resume; offers a Handoff-or-try-anyway choice instead when a non-derived session's source agent no longer has it, see `sourceSessionExists()` above), `h` handoff (post-launch folds a merge/split product into the new real session), detail-panel `Enter` resume-or-copy choice, `a` auto-tag (sequential batch with per-item progress and partial-failure tolerance), `e` rename title, `y` copy to clipboard, `d` digest reader (nested mini-screen, plain narrative summary, no knowledge coupling, see `k` below), `k` knowledge review (see below), `c` view context, `i` inject AGENTS.md (preview-then-confirm, sibling to `w`). [untested]

**Action handlers split into `sessions-actions.js` (Phase 2, issue #88).** `doScan`/`doOrganize`/`doRefreshKnowledge`(`k`)/`doMerge`/`doSplit`/`doKnowledge`(`w`)/`doNewAgent`, each a substantial, mostly self-contained LLM- or mutation-driving flow, moved out of `mount()`'s closure into that sibling file as functions taking an explicit `ctx` (built once in `mount()`: `{app, state, foldersBox, listBox, detailBox, currentRow, reloadFolders, reloadList, asyncReviewFlowRunning}`), the same `ctx`-object pattern `tutorial-runner.js` established for `startTutorial()`. `sessions.js` keeps a thin same-named wrapper per handler (`const doScan = () => actions.doScan(ctx);`) at the exact spot the original inline definition lived, so every key binding (`screenKey`/`listBox.key`/`foldersBox.key`) and `openActionMenu()`'s item list reference the same names unchanged. `ctx.asyncReviewFlowRunning` is the one field these functions mutate (was a bare `let` closed over by all five async handlers; centralizing it into `ctx` is what makes moving them out of `mount()`'s closure possible at all). `doHandoff` (also named in the issue's plan) was already extracted earlier, into `resume-handoff.js`, shared with the Calendar tab. Pure mechanical extraction, verified by the full e2e suite (`test/e2e/demo-e2e.test.js`, `test/e2e/sessions-sort-e2e.test.js`) with no test changes needed.

- **`Shift+T`: pick a sort order directly, instead of `Shift+O`'s blind
  cycle** (issue [#51](https://github.com/krapie/mycelium/issues/51)).
  Opens `menu()` (`widgets/pickers.js`) with all 4 orderable
  combinations, newest/oldest first, title A→Z/Z→A, writing values in
  the same `state.sortBy` field `Shift+O`'s `SORT_CYCLE` already uses.
  The picker shares `title` and adds `title-desc`, `date-asc`, and
  `date-desc`; `Shift+O` remains unchanged and is still the only way to
  reach `agent` sort. `sortRows()` gained three comparators that didn't
  exist yet: `title-desc` (flipped `title` compare), `date-asc` (a real
  ascending sort), and `date-desc` (a real descending sort). The
  picker's "Recently active first" option deliberately uses `date-desc`, not
  `Shift+O`'s `recent`; `recent` is a bare pass-through of whatever
  `data.sessions()` already returned, which is FTS relevance order while
  a search is active, not date order, so reusing it would have made
  "Newest first" silently mean "whatever order was already on screen"
  mid-search. [tested] (`test/e2e/sessions-sort-e2e.test.js`, all 4
  options via real keypresses against a fixture where title/date-asc/
  date-desc/agent orders are all distinct permutations; a dedicated case
  confirms "Newest first" still means literal date order with a search
  active, unlike `recent`; Escape leaves the order untouched)
- **`reloadList()` preserves session identity across a rebuild, not just
  numeric position** (real bug, found by CodeRabbit review on PR #58,
  same class as `reloadFolders()`'s own fix above). Two sessions can
  render byte-identical Sessions-panel rows; `setItems()` (neo-blessed)
  restores the cursor by matching the previously selected row's rendered
  text against the new items, a content match, not an identity one, so
  it could silently select the wrong one of two identical-looking rows.
  Worse than `reloadFolders()`'s version: `reloadList()` runs after
  nearly every mutation (rename, tag, move, delete, merge, split,
  auto-tag), several of which can also resort the list, so restoring by
  the old numeric index alone isn't sufficient here. Fixed by tracking
  the actually-selected session's `id` across the rebuild
  (`rows.findIndex((r) => r.id === wantId)`) instead of trusting either
  blessed's own heuristic or a bare index. [tested]
  (`test/e2e/sessions-list-duplicate-rows-e2e.test.js`, confirmed to
  fail on the pre-fix code, reproducing the exact wrong-session
  selection)
- **`k`: knowledge review, deliberately unrelated to Digest (`d`),
  mirrors `o` (smart organize) exactly, not the digest reader.**
  `runKnowledgeReview()`: reuse whatever `insight.js`'s
  `pendingKnowledgeReviews()` already has (fast path, the daemon's
  independent `knowledgeReviewCycle` may have already computed it
  overnight), else compute fresh for *today* via
  `proposeKnowledgeRefreshes()` with a spinner. Either way opens the
  same `multiSelectList` review `o` uses, all pre-checked, `Enter`
  applies, `Esc`/unchecking dismisses. Approving a folder writes its
  KNOWLEDGE.md (`promoteKnowledge()`), that's the content decision, kept
  separate from which directories actually receive it. Reworked into its
  own top-level command from an earlier version nested inside the
  digest reader, since the two features have nothing to do with each
  other. [tested] (`test/e2e/demo-e2e.test.js`'s `k (queued path)`/`k
  (fresh path)`)
- **`applyKnowledgeApprovals()`: a folder's directories are a second,
  separate decision from approving its knowledge.**
  `dirsForFolder(folder)` returns every distinct directory *any* session
  in that folder happened to run in, which isn't the same as "the
  project's directory." A folder groups by content topic, not by repo:
  a one-off question asked from an unrelated repo's terminal still gets
  classified into the real project's folder if the content matches, so
  `dirsForFolder()` can return a real project directory and an unrelated
  one side by side. The original version injected into all of them
  unconditionally on approval, silently writing AGENTS.md into
  directories that had nothing to do with the actual project (found via
  a real user's store). Fixed by splitting the decision: 0 or 1
  directory injects straight through (no ambiguity, same trust level as
  before); 2 or more opens a second `multiSelectList` (all pre-checked)
  so a directory that doesn't belong can be unchecked before anything is
  written, mirroring `n`'s own directory picker (`launch.js`'s
  `resolveDir()`). [tested] (`test/e2e/demo-e2e.test.js`'s "a folder
  spanning 2+ real directories asks which ones to inject into")
- **`applyKnowledgeApprovals()` restores focus to `listBox` after the review picker closes.** Found while re-rendering `demo/tapes/*-full.tape` for the retention step (#103); the real 20-step tutorial presses `k` immediately before Merge, a sequence no existing test covered (the e2e "full lifecycle" walkthrough uses `c`/Escape there instead), which silently broke `Space`/`Shift+M` (both `listBox.key()` bindings) right after approving a knowledge review: focus was left nowhere in particular once `multiSelectList` destroyed itself. Confirmed via `git show` on the Phase 2 extraction (#101) that this was already missing in the original, pre-extraction `sessions.js` code, a genuinely pre-existing gap, not a regression from that split. [tested] (`test/e2e/demo-e2e.test.js`'s "k: listBox regains focus after apply")
- **`multiSelectList`'s optional `previewText`, and `p` inside the
  knowledge review, the actual `confirmText()` checkpoint the review
  checklist was missing.** The checklist's own item label truncates to
  about 60 chars, nowhere near enough to actually judge content bound
  for a real project's AGENTS.md; `k`'s review let a folder get approved
  (and injected) on the strength of a one-line snippet alone.
  `multiSelectList(app, label, items, cb, { previewText })`
  (`widgets/pickers.js`) is a generic, opt-in addition: `p` opens a full
  scrollable `textView` of `previewText(currentItem.value)` for
  whichever row is highlighted, closes back to the still-live checklist
  on `p`/`q`/`Escape` again. Only `k`'s folder-approval checklist wires
  it up (`sessions.js`). [tested] (`test/e2e/demo-e2e.test.js`'s "p
  opens a full preview...")
- **`n`: one flow for launching a new session, either here or as a
  copyable command, no separate `Shift+N` keybinding.**
  `launchAgent()`'s agent-picker to directory-picker is followed by a
  third choice, "open here" or "copy command," the exact same shape
  `resume-handoff.js`'s `onDetailEnter()` already offers for resuming an
  existing session (same `resume.openHere`/`resume.copyCommand` i18n
  strings, reused rather than duplicated). "Open here" hands the
  terminal over to the child agent process via `foreground()`
  (`spawn(..., {stdio: 'inherit'})`), the same tty, blocking the whole
  TUI until that one session exits. "Copy command" instead builds a
  `cd <dir> && <bin> <args>` line (`agents.js`'s `newCommandLine()`) and
  copies it to the clipboard, paste into as many separate terminal tabs
  as you want, since there's no portable way for a terminal app to open
  a genuinely new tab or window across terminal emulators. Both branches
  run `injectAgentsMd()` first, skipping it on the copy path just
  because it doesn't itself launch anything would silently degrade
  whatever gets pasted. [untested]

The directory picker (`resolveDir()`) **creates the chosen directory** (`mkdir -p`, after a confirm menu) instead of aborting when it doesn't exist, since handing a session off into a fresh workspace is a first-class flow: the whole point of `h`/`n` is to seed the next agent's dir with the folder's KNOWLEDGE via `injectAgentsMd()`, and that dir often doesn't exist yet. Handoff (`resume-handoff.js`'s `doHandoff()`) also **prefills the picker with the handed-off session's own `projectDir`/`cwd`** (`launchAgent({defaultDir})`) rather than the mycelium process cwd, and offers that path even if it no longer exists (`resolveDir()` will offer to recreate it). [untested]
- **`.`: a "what do you want to do?" action palette.** `openActionMenu()`
  (`sessions.js`) opens a menu of the common session actions, each label
  showing its own single-key shortcut so the menu doubles as a way to
  learn the keys without memorizing them up front. **Grouped by scope**
  under non-selectable `SESSION`/`FOLDER` headers (a small `menu()`
  widget extension: a choice with `header: true` renders dimmed/indented
  and is skipped on select) so it's clear which actions act on the
  selected session (handoff, details, split, merge) vs. the folder or
  view you're browsing (scan, organize, insights, new task). Context
  aware: the SESSION group only appears when something's selected
  (Merge needs 2+; handoff/details/split need a current row).
  Deliberately excludes actions that are neither: Digest (`d`, global
  and date-based) and Refresh-knowledge (`k`, a review inbox for the
  daemon's prepared updates, scoped to *today's* active folders) stay on
  their own keys. Every entry's value is the *exact same handler* its
  key triggers (`doScan`/`doOrganize`/`doMerge`/`doSplit`/`doHandoff`/
  `doNewAgent`/`doKnowledge`/`drillIntoDetail`), so the key and the menu
  can't drift. [tested] (smoke e2e: opens on `.`, closes cleanly on Esc,
  input not wedged, `test/e2e/demo-e2e.test.js`; FOLDER group's exact
  item order and length asserted directly, plus a real Escape-closes-it
  check; the individual actions are covered by their own key-path tests)
- **Status bar shows the short Context Flywheel loop, not the full
  stage-by-stage breakdown.** `updateStatusBar()` renders `i18n.js`'s
  `lifecycle.bar`, `Capture·s → Organize·o → Learn·w → Reuse·n`, plus
  the `?`/`q` hint. It used to spell out all four stages and every key
  belonging to each (`Capture·s → Organize·m/t/o → Learn·a/w →
  Reuse·n/h/r`), the only thing trying to teach the whole model on a
  permanent one-line status bar visible on every screen. The current
  form keeps the same four canonical stage names but pairs each with
  just its one flywheel key, matching the day-to-day loop the tutorial's
  own recap teaches, not the full key inventory. Digest (`d`) is real
  and still documented in its own line below; it just isn't one of these
  four canonical stages. The full breakdown moved into `help.text` (`?`
  modal) as a leading section, the loop first, the complete key-by-key
  reference below it. Factored out of `setLevel()` so `reloadAll()` can
  also refresh it, a language switch via `l` otherwise left it in
  whichever language was active at mount time. [untested]
- **`asyncReviewFlowRunning` guards `o`/`w`/Shift+S/Shift+M against a
  double-press while the LLM call is still in flight.** All four are
  async: show a spinner, `await` a real `complete()` call, then open a
  review modal (`o`/`w`/Shift+S) or apply directly (Shift+M has none).
  None disable their own key while waiting, so an impatient repeat press
  used to start a second concurrent run, a second spinner, a second LLM
  call, and eventually a second review modal stacking on top of the
  first. Closing just the top one left the other still parented
  underneath, so the tutorial's own `isModalOpen()` check never saw the
  screen's child count drop back to baseline, permanently stuck waiting
  for a close that could never fully arrive. One shared flag covers all
  four (mutually exclusive anyway), set on entry and released the
  instant each one's own immediate step finishes, never held through the
  later async best-effort auto-summarize phase merge/split both have.
  [tested] (`test/e2e/demo-e2e.test.js`'s "an impatient double Shift+S
  while the LLM call is in flight" case double-presses inside the mock
  delay window and asserts only one modal opens and closing it returns
  exactly to baseline; the same file's merge-then-immediate-split case
  is the regression test for the guard-scope revert mentioned above)

## TUI: Calendar tab (`src/tui/views/calendar.js`)

Month grid, day list, and detail, same drill-down language as Sessions. Grid left/right move the day cursor by 1 day and up/down by 1 week; both roll into the adjacent month at the edges (moveDay uses Date arithmetic and reloads that month's counts when the boundary is crossed). PgUp/PgDn jump a whole month, keeping the same day-of-month. **`r`/`h`/detail-Enter are about 40 lines independently duplicated from Sessions**, a deliberate, self-acknowledged choice by the original author (resume and handoff churned enough that sharing felt riskier at the time), the clearest extraction candidate in the codebase. Tab activate/deactivate preserves the calendar's own cursor position across switches (lazy created once, cheap to reactivate). [untested]

## TUI: Tutorial / `mycelium demo` (`src/tui/tutorial.js`, `tutorial-runner.js`, `tutorial-data.js`, `tutorial-mock-llm.js`, `personas.js`)

**Persona-selectable mock content (`src/tui/personas.js`).** Before seeding, both `mycelium demo` and a first-run user who opts into the tour pick one of three personas via a `menu()` picker (`pickPersona()` in `tui/index.js`): **Software Engineer** (an Amazon-retail-style developer building a new "Express Reorder" feature across a backend and a frontend session, plus two more unrelated storylines, 6 sessions total), **Cloud Support Engineer** (cross-service troubleshooting an on-prem to VPC connectivity issue across separate DX/VPC/ALB sessions that turn out to share one MTU root cause, merged 3-way, plus a second S3 case, 5 sessions total), and **Solutions Architect** (researching AI agent platform best practices and reference architectures for a customer, merged into one body of research that feeds a proposed architecture, plus two more customer-meeting storylines, 6 sessions total). Each persona bundles, per storyline, its own `{folder, keywords, knowledge, sessions}`, and for the one storyline that's the tutorial's merge/split target, `splitLabels`, so `tutorial-data.js` (`buildMockSessions(personaId)`) and `tutorial-mock-llm.js` (`createTutorialMockProvider(personaId)`) both derive from this single source instead of maintaining separate copies of the same folder names/keywords (a real bug class earlier in this feature's history: folder-name mismatches between the two files broke merge/split). Each persona now includes one `opencode` mock session alongside `claude`/`codex`/`kiro`, converted from a previously redundant `claude` session (never a merge target, so Shift+M/Shift+S demo behavior is untouched) rather than dropping any existing adapter to zero. `test/tutorial-data.test.js`'s source-validity check now derives its allowed set from the real `ADAPTERS` registry instead of a hardcoded `['claude', 'codex', 'kiro']` list, so a future adapter addition can't silently go unchecked the way this one would have. `seedMockSessions(personaId)`/`startTutorial(app, onDone, personaId)` thread the choice through; `i18n.js`'s step2/4/5/13 body strings take extra interpolation args (session count, merge-target folder) via `t()`'s existing `(fg, ...args)` support. `personaId` defaults to `'swe'` wherever omitted. [tested] (`test/tutorial-data.test.js`, `test/tutorial-mock-llm.test.js` cover all three personas' data/ classification/knowledge/split output and source validity; `test/e2e/demo-e2e.test.js` has a dedicated case driving the CSE persona's real 3-way merge to split through the fake-terminal harness)

`seedMockSessions()` also pre-stages a knowledge-refresh proposal (`insight.js`'s `writePendingKnowledgeText()`, using the merge storyline's own canned `knowledge[locale]` text, the same content `w`'s mock preview would show for that folder) for the merge-target folder, as if the daemon's independent `knowledgeReviewCycle` had already computed it overnight. This lets step 10 (`k`) hit the same "reuse whatever's queued" fast path a real user gets when the daemon beat them to it, and sidesteps a genuine problem: every persona's mock session dates are backdated (`daysAgo: 1` to `10`) for calendar-tab realism, so `k`'s own "compute fresh for *today*" fallback would find zero active folders during a scripted run. Cleanup is automatic, not special-cased: `endTutorial()`'s existing `pruneEmptyFolders()` call removes any folder directory with no real session left in it once demo sessions are swept, taking a leftover pending file with it too.

**Bilingual (en/ko) persona content, not just bilingual chrome.** Every persona's `title`/`summary`/`turns` (per session) and `knowledge`/`splitLabels`/`keywords` (per storyline) are `{en, ko}`, each turn is one `{role, en, ko}` object, not two parallel arrays, so the two languages can't silently drift apart in length or order. `folder` (a real directory name under `~/.mycelium-demo/tree/`) and `tags` stay single, shared, ASCII values in both languages, mirroring how real project folder names and tech-stack tags stay English/ kebab-case even on Korean-speaking teams. `keywords` is genuinely language-specific, not just translated, it's matched against whichever language the mock summary is actually rendered in. `buildMockSessions(personaId, locale)` / `createTutorialMockProvider(personaId, locale)` resolve `.en`/`.ko` at build time; `locale` defaults to `i18n.js`'s `getLocale()`. A new `pickLanguage()` step (`tui/index.js`), "Choose your language / 언어를 선택하세요," shown bilingually since the language isn't known yet, runs right before `pickPersona()`, for both `mycelium demo` and first-run onboarding, so the persona picker's own labels and everything the tutorial seeds/narrates after it are already in the picked language. `sessionsView()`'s status bar (`app.setStatus(...)`) is otherwise only re-set on a panel-level change (`setLevel()`), which used to leave it in whatever language was active when the view first mounted; factored into `updateStatusBar()`, now also called from `reloadAll()`. For an already-onboarded real session, **`l`** (global, `app.js`) confirms and switches via the same `setLocale()` plus restart `mycelium lang <en|ko>` already required, a live in-place hot-swap isn't safe since `sessionsView()` doesn't clean up its own `screen.key()` bindings on unmount. [tested] (`test/tutorial-data.test.js`/`test/tutorial-mock-llm.test.js` assert Korean content/classification/knowledge/split-labels match their English counterparts 1:1 in shape; `test/e2e/demo-e2e.test.js`'s "ko locale" case drives a real organize→learn flow and asserts the saved KNOWLEDGE.md file itself contains Korean text, not just Korean menus around English content)

**`mockSplit()`'s split-range computation is dynamic, not hardcoded.** Every persona's individual mock sessions happen to have 4 turns each, but `mergeSessions()` prepends a provenance separator turn (role `'system'`) before each merged block, and the CSE persona's merge target is a 3-way merge, so the real turn count the split prompt numbers varies by persona and is no longer always 4. `mockSplit()` reads the actual highest turn number out of the prompt via regex, splits it roughly in half, and labels the two halves with the active persona's `splitLabels`, a fixed response used to silently drop every turn past 4 for any merge bigger than 2x2.

**Highest state-machine complexity in the app.** `startTutorial()` (`tutorial.js`) is setup/wiring only: it mounts the narrator box, toggles `MYCELIUM_DEMO_MODE`, and builds a `ctx` object; the actual step-walking engine (`render`/`finish`/`settleAt`/`pollUntil`/`advanceFrom`/`onKeypress`/`matchesWaitFor`, all mutually recursive over the shared step cursor) lives in `tutorial-runner.js` as named functions taking that `ctx` explicitly instead of closing over locals (Phase 2 split, issue #88; `endTutorial`/`injectDemoSessions` are passed into `ctx` rather than imported by `tutorial-runner.js`, to avoid a cycle between the two files). A narrator overlay runs its own `app.screen.on('keypress', ...)` listener alongside (never wrapping) sessions.js's real handlers, inferring "did a real action's modal open/close" by polling `app.screen.children.length` against a captured baseline, a generic heuristic that works because every picker/viewer in the codebase parents itself to `app.screen`. 20-step script: an opening step stating what Mycelium actually is (Capture → Organize → Learn → Reuse), merged with the panel-navigation lesson (← → between Folders/Sessions/Detail), an action-palette intro (`.`), then the full lifecycle, Scan (`s`) → Organize (`o`) → Learn (`w`) → Reuse (`n`, an agent picker → directory picker → copy-command flow that writes a real `AGENTS.md`, see below, not the read-only `c` preview this replaced) → a retention takeaway naming why that snapshot matters (Claude Code prunes old sessions, Codex/Kiro don't, so `n`/`h` keep working regardless) → Knowledge review (`k`) → session lineage (Shift+M merge, Shift+S split) → freeform explore, closing on a recap of the day-to-day loop (`s`/`o`/`w`/`n`, framed as "the Context Flywheel," noting that most of it already runs on its own in the background so pressing those keys is mostly reviewing and confirming, not starting from scratch). `render()` computes the visible `Step N/Total` label from `STEPS.length` and the current index rather than baking a number into each title string, so inserting or removing a step is a pure array edit. The opening step's `waitFor` is `'enter'`, on that exact screen Enter is also `sessions.js`'s own real `foldersBox.key('enter', drillIntoSessions)`, so pressing it both advances the narrator and performs the literal "step into Sessions" action the lesson describes. Mixing `waitFor`+`thenWait` (poll for a real modal), plain `waitFor` (a literal key), a `shift: true` flag (blessed's raw keypress reports Shift+M as `key.name: 'm'` plus `key.shift: true`, not the `'S-m'` combo-string form only `element.key()` bindings understand), and `pollOnEntry` (used by the merge title-prompt step and the Reuse step's picker-chain-close step, both of which poll for the state change directly rather than waiting on one specific key).

**Reuse step demonstrates the real `n` mechanism, not a preview of it.** `doNewAgent()` (`sessions.js`) passes `copyOnly: !!app.tutorialSignal` into `launchAgent()` (`launch.js`), truthy for the tutorial's whole duration, so its `n` step can never foreground a real, possibly-billed agent subprocess on a stray click; it always takes the copy-command path. `launchAgent()`'s agent-availability check and `agents.js`'s `newCommandLine()` both also bypass the real `which()` install check while `MYCELIUM_DEMO_MODE === '1'` (the same flag `scanner.js` already branches on to skip real adapter scanning during a tutorial run), CI and most contributors' machines have no agent CLI installed at all, which would otherwise leave the picker empty and strand the step's `thenWait: 'open'` poll forever. Every mock session is stamped with a real, disposable `projectDir` (`tutorial.js`'s `tutorialProjectDir()`, `${HOME}-tutorial-repo`), created in `injectDemoSessions()` and removed in `endTutorial()`, so the step's directory picker offers a clean real suggestion and its "go check the real AGENTS.md" instruction points somewhere genuinely real (but fake), never the user's actual project. [tested] (`test/e2e/demo-e2e.test.js`'s dedicated `n` case asserts `copyOnly` skipped the choice menu and a real `AGENTS.md` landed on disk with the folder's actual knowledge; `test/agents.test.js` covers the `MYCELIUM_DEMO_MODE` bypass)

**Skip-ahead matching, restricted to distinctive keys.** Because this listener only narrates alongside sessions.js's real handlers, a human who presses a later step's key before the current step's own, for example `o` while still on step 1's pure panel-navigation lesson, still triggers the real action regardless. An exact match on the current step still always wins; failing that, it scans forward for the first later step this keypress satisfies, but **only** for `o`/`w`/`n`/Shift+M/ Shift+S (`AMBIGUOUS_KEYS` in `tutorial-runner.js` excludes `enter`/`left`/ `right`, since those are pressed constantly for reasons that have nothing to do with the tutorial script and a false match on one of them could silently jump the narrator several steps ahead). [tested] (`test/e2e/demo-e2e.test.js`'s "pressing a later step's key early" case drives the legitimate `o` skip-ahead end to end and asserts the narrator still reaches `completed: true`; "a stray Enter on step 1 does not falsely cascade the narrator forward" is the regression test for the false-match case)

**`.`-menu selections advance steps too, via a signal, not by guessing from Enter.** Selecting a palette item confirms via Enter, the same key that confirms or closes lots of other dialogs, so raw keypress-matching structurally can't tell "Enter selected Organize from the menu" apart from "Enter did something unrelated." `sessions.js`'s `doScan`/`doOrganize`/`doKnowledge`/`doMerge`/`doSplit`, the same named functions already shared between direct-key and menu dispatch, each call `app.tutorialSignal?.(name)` past their own guard checks, so e.g. Shift+M with fewer than 2 selected never fires a false "merge happened" signal. `tutorial.js` consumes it with the same lifecycle as `app.quitGuard`, and shares the exact same advance-and-poll tail as a matched keypress, a menu-triggered organize/knowledge/merge/split still waits for the real review modal to open before advancing; only Scan (no review modal at all) advances on the signal itself, fired at genuine completion (`scan.done`), not function-entry. [tested] (`test/e2e/demo-e2e.test.js`'s "selecting Organize from the `.` action menu advances the narrator too" and "the new Scan step advances via the `.` menu too" cases drive both real menu-selection paths end to end)

**Scan step: the Sessions view starts genuinely empty, and pressing `s` is what fills it in.** `index.js`'s real tutorial-launch paths (`mycelium demo` and first-run onboarding) mount the Sessions view empty and call `prepareTutorialProvider(personaId)` only, LLM mock plus a pre-staged knowledge proposal, no session rows yet. The mock sessions are written by `injectDemoSessions(personaId)` (`tutorial.js`), fired from `app.tutorialSignal('scan')`, the same signal `sessions.js`'s `doScan()` sends on genuine completion, so "press `s` to capture them" is literally true, not staged: nothing is on screen until that exact keypress, then the persona's full mock set appears via the caller-supplied `reloadSessions` callback. `seedMockSessions()` still exists as a convenience wrapper (both steps, eagerly) for callers that want the whole demo store ready without driving the tutorial through its own Scan step; most of the e2e suite still uses it, passing `sessionsPreSeeded: true` to `startTutorial()` so the Scan step's own injection is skipped for them (`injectDemoSessions()` isn't idempotent, `buildMockSessions()` stamps a fresh `randomUUID()` per call, so injecting on top of an eager pre-seed would double the set). Separately, `scan()` itself reads each agent's real global store (`~/.claude`/`~/.codex`/`~/.kiro`, and OpenCode's own `opencode.db`), completely unaffected by `MYCELIUM_HOME`, a problem for both tutorial-launch paths, not just `mycelium demo`'s isolated walkthrough: first-run onboarding runs against the real `~/.mycelium`, so a real, unguarded `scan()` there would import the user's actual real content into the very same batch `injectDemoSessions()` is about to add. `startTutorial()` (`tutorial.js`) sets `MYCELIUM_DEMO_MODE='1'` itself for the tutorial's whole lifetime, saving and restoring whatever value was there before (so `mycelium demo`'s own child-process `MYCELIUM_DEMO_MODE=1` isn't disturbed either); `scan()` skips the real `ADAPTERS` loop entirely while it's set, so the real scan alongside the mock injection always reports `scanned 0, imported 0` for as long as either tutorial flow is active. The user's actual first real scan still happens, just once onboarding concludes and `startUpkeepAndRecheck()`'s background `scanCycle()` takes over (`index.js`), not interleaved with the demo walkthrough itself. [tested] (`test/scanner.test.js`'s `MYCELIUM_DEMO_MODE` case for the scanner-side guard; `test/e2e/demo-e2e.test.js`'s "the Sessions view is genuinely empty until the Scan step" case for the empty-then-inject behavior end to end, "the new Scan step advances via the `.` menu too" for the already-pre-seeded/no-duplication path, and the two `startTutorial()` set/restore `MYCELIUM_DEMO_MODE` cases, both the normal unset-before case and `mycelium demo`'s own pre-set-to-'1' case)

**Exit model, deliberately simple.** `q` exits the tutorial from any step, immediately, no confirm, checked once at the very top of `onKeypress`, before even the `waiting` gate, so it works reliably mid-wait or with any real modal open. Only counts as a full "completed" run (which `cli.js`'s `demo` command reads as "hand off to the real TUI") if pressed on the actual last step; `q` on any earlier step is just "done early, no handoff." Escape is not handled by the tutorial at all, on any step, it just does whatever the real widget/view underneath does with it. This replaced an earlier design where Escape doubled as "abort the tutorial," which kept colliding with real modals' own close key as a side effect, so the whole mechanism was cut in favor of one rule that holds everywhere: q exits, Escape closes. `app.quitGuard` still suppresses the app's own global `q` binding for the tutorial's duration and is released via `setImmediate`, not synchronously, to dodge a same-physical-keypress race with that global binding. `app.js`'s Ctrl+C binding is deliberately not gated by `quitGuard` at all: Ctrl+C is a hard, unconditional exit throughout, by design. `o`/`w`/Shift+S all call real LLM-bound functions; `seedMockSessions(personaId)` swaps `llm.js`'s `complete()` over to `tutorial-mock-llm.js`'s `createTutorialMockProvider(personaId)` for as long as the mock sessions exist, so these resolve quickly and deterministically instead of via a real subprocess call. The returned provider still resolves after a deliberate ~5s delay (`MOCK_DELAY_MS`, overridable via `MYCELIUM_DEMO_MOCK_DELAY_MS`), not instantly, since a 0ms response is its own regression: `app.js`'s animated spinner never gets a frame to actually animate and the wait reads as "did that run at all?" The mock's own dispatch/parsing now branches on the same `locale` the real prompts follow (`config.js`'s `contentLocale()`) so a demo run stays internally consistent.

**Demo to real handoff.** Finishing the tutorial's final step (`completed: true`, `q` pressed on the actual last step) no longer just resets into the by-then-empty `~/.mycelium-demo` store. Instead `app.quit(DEMO_HANDOFF_EXIT_CODE)` exits the isolated child process with a sentinel code; `cli.js`'s `demo` command watches for exactly that code on the child's `exit` event and, only then, dynamically imports and runs the real TUI in the (unmodified-env) parent process, landing the presenter in their actual `~/.mycelium` data instead of a bare shell prompt. `q` pressed on any earlier step just exits plainly, no handoff. On a full handoff, `cli.js` also reads the isolated demo store's own `config.json` for whichever locale was picked in `pickLanguage()`, and calls the real `setLocale()` with it before starting the real TUI, so continuing straight into real data feels linguistically seamless. Deliberately scoped to the full-handoff path only: previewing the demo in a different language shouldn't silently change real settings unless the presenter actually continues into real data right after. `render()`'s persistent footer (`tutorial.exitHint`, "q: exit tutorial") is step-aware: every step but the last keeps that wording, the last step shows a distinct `tutorial.finishHint` ("q: finish & switch to your real data") instead. Before starting the real TUI, `cli.js` also stamps `onboarded: true` onto the real config, a real bug had the handoff carry over locale but not this flag, so `runTui()`'s own onboarding check saw a "first launch" immediately after the tutorial and re-showed the language/tour picker on top of the just-handed-off real session list. [tested]

**Handoff transition speed and stray-keystroke safety.** From child-exit to a rendered real screen, `cli.js`'s handoff branch used to do three cold `await import()`s in the visible gap. Fixed with three changes: (1) `import('./tui/index.js')` is kicked off right after spawning the child, not awaited until the handoff branch, so the cold import resolves in the background during the tutorial's own tens of seconds of interaction; (2) a locale-aware transition message prints immediately at the top of the handoff branch, before any other async work; (3) `process.stdin` is actively resumed then drained for a deliberate 120ms during the handoff, discarding whatever arrives, since an impatient repeat `q` right after the first was confirmed to leak into the newly-mounted real session and could have exited it. **Known remaining limitation**: the shell now paints about 200ms after the child exits, but a further freeze, roughly 2s for a 65-session real backlog and scaling with backlog size, still follows, because `scan()` blocks the event loop synchronously. That needs `scan()`'s file I/O converted to async, a separate, larger, not-yet-scoped change. [tested] (`buildMockSessions()` and `tutorial-mock-llm.js`'s prompt-dispatch/ classification/folder-lookup logic are unit-tested as pure functions; `test/e2e/demo-e2e.test.js` drives the real interactive state machine end to end: organize→learn→reuse→merge→split, the exit-key model, and the demo→real handoff itself)

**TUI testability feasibility note** (investigation only, no code changed). `isModalOpen()` (`app.screen.children.length > baseline`) is the one thing blocking the STEPS reducer from being unit-tested without blessed. Promoting it to an explicit `app.modalDepth` counter would make the reducer testable in isolation, but it isn't a localized change: every picker/prompt/viewer that self-parents to `app.screen`, all of `src/tui/widgets/*` plus every ad hoc box/list in `sessions.js`/ `calendar.js`/`launch.js`, would need to increment or decrement it consistently on every exit path. That's cross-cutting surgery with its own risk profile, explicitly out of scope here; a follow-up plan should treat it as its own reviewed change.

**`isModalOpen()`'s blind spot to permanent widgets** (real bug, fixed). The `app.screen.children.length > baseline` heuristic only detects widgets that get freshly parented to the screen, it's blind to a visibility toggle on something mounted once and reused, exactly what `app.js`'s `toast` widget is. `sessions.js`'s merge (`Shift+M`) and split (`Shift+S`) handlers each start a second, synchronous auto-summarize spinner immediately after their own review modal is destroyed; the narrator's `thenWait: 'close'` poll saw the review modal's child-count drop and advanced right away, while the auto-summarize spinner was still visibly on screen underneath the next step's caption. Fixed with a `busyWidgets` reference counter on `app`, incremented and decremented by both `startSpinner()` and `startProgressBar()` around their `stop()`, exposed as `app.isBusy()`; `isModalOpen()` now checks `app.screen.children.length > baseline || app.isBusy()`. [tested] (re-verified via a disposable VHS tape driving the real `mycelium demo` end to end, frame-extracted at the split step's confirm-to-auto-summarize transition before and after the fix; `test/e2e/demo-e2e.test.js`'s existing merge/split coverage continues to pass unchanged)

`test/e2e/demo-e2e.test.js` doesn't unit-test the STEPS reducer in isolation, it sidesteps the question by testing the real system end to end instead. `test/tui-helpers.js`'s `createTestApp()` gives `createApp()` fake `input`/`output` streams, and writing real bytes to the fake input stream drives blessed's actual keypress parsing, which the real `element.key()` bindings depend on (a bare `screen.emit('keypress', ...)` does not reach them). The test then uses the exact same `screen.children.length > baseline` heuristic `isModalOpen()` uses internally, from the outside, to know when to send the next key, real coverage of the actual narrator, widgets, and data layer together, at the cost of not being a fast, isolated unit test of the reducer alone.

**Narrator box could be hidden behind a real modal opened on top of it** (real bug, fixed). The narrator's own box is created once, at tutorial start, bottom-anchored and full-width. Every real widget a later step opens gets parented to `app.screen` afterward, so blessed draws it on top wherever the two overlap; `textView()` alone is tall enough to reach into the narrator's own bottom strip. Reported directly: opening the context viewer on step 7→8 visually covered the narrator's guidance, making it look stuck. Fixed with `box.setFront()` called on every `render()`, so the narrator always redraws on top of whatever opened since, no matter which step or which real widget. [tested] (`test/e2e/demo-e2e.test.js`, confirmed to fail on `main` before the fix by asserting the narrator box's position in `app.screen.children` right after the context viewer opens)

---

## Cross-cutting duplication (architecture revamp candidates)

1. ~~**Folder-subtree matching**~~ **FIXED.** Was 5+ independent
   implementations of `folder===X || folder?.startsWith(X+'/')` across
   `organize.js`/`index-db.js`/`insight.js`. Extracted to
   `isInSubtree(sessionFolder, scopeFolder)` in `src/organize/folders.js`,
   re-exported through the `organize.js` barrel; `index-db.js`/
   `insight.js` import it the same way they already import `isArchive`.
2. ~~**Backlink-array cleanup on delete**~~ **CORRECTED, not extracted.**
   Re-inspecting `deleteSession`/`unmerge`/`unsplit` directly found only
   `deleteSession` does a real full-store backlink **sweep** (checks
   every other session's `continuedTo`/`mergedFrom`/`supersededBy`/
   `splitInto`). `unmerge`/`unsplit` each clear a **single known field on
   specific already-known ids**, a materially different, thinner
   operation with no real logic to share with the sweep. No helper
   extracted; this entry stays only as a correction to the original
   survey.
3. ~~**"First real user turn" extraction**~~ **FIXED**, deliberate
   behavior change. `handoff.js`/`insight.js` used to bypass
   `schema.js:firstUserText()` with their own inline
   `turns.find(t => t.role === 'user')`. Split `firstUserText()` into
   `firstUserTurn()` (the untruncated turn, new export) plus
   `firstUserText()` (200-char preview built on top of it), since
   calling `firstUserText()` directly would have also imposed its
   200-char list-preview cap onto handoff's ~800-char excerpt and
   insight's ~80-char digest line. Both callers now use `firstUserTurn()`
   and apply their own existing truncation. Covered by
   `test/schema.test.js`, `test/handoff.test.js`, and an addition to
   `test/insight.test.js`.
4. ~~**Resume/handoff/copy trio**~~ **FIXED.** About 40 lines that were
   duplicated wholesale between `sessions.js` and `calendar.js`
   extracted into `createResumeHandoff(app, {getCurrentRow, afterResume, afterHandoff})`
   in `src/tui/resume-handoff.js`. `getCurrentRow`/`afterResume`/
   `afterHandoff` stay as per-view parameters rather than being unified
   further: sessions.js's detail-triggered resume explicitly returns to
   the 'sessions' level while its handoff path doesn't, a real
   pre-existing difference this extraction preserves; calendar.js uses
   one shared `afterAction()` for both. Manually smoke-tested via tmux
   against the demo store, `r`/`h`/detail-Enter all verified in both the
   Sessions panel and the Calendar tab, no crashes. No automated test
   coverage (blessed/TUI code, same as the rest of the TUI).
5. **Live-preview-on-navigate.** The same arrow-key-preview idiom
   hand-copied 3 times: folders panel, sessions list, calendar day list.
6. **LLM batching.** Three different concurrency models across
   `learn.js`, `organize.js`'s two batch functions.
7. ~~**`organize.js` is a 595-line god-module**~~ **FIXED.** Split into
   `src/organize/folders.js` (folder CRUD), `src/organize/classify.js`
   (the LLM classification workflow), `src/organize/lineage.js` (manual
   mutation plus merge/split/continuation lineage), with
   `src/organize.js` kept as a barrel re-export
   (`export * from './organize/*.js'`) so every existing importer's
   `'../organize.js'` path is unchanged. Modeled on k9s's
   per-resource-type DAO split (`internal/dao`), one small file per
   responsibility behind a stable import path, not a deep layered
   folder tree.
8. ~~**`daemon.js` mixes** cycle/scheduling policy with OS process
   lifecycle~~ **FIXED.** Split into `src/daemon/cycles.js`
   (scan/organize/digest cadence) and `src/daemon/process.js`
   (spawn/detach/pidfile), same barrel pattern as `organize.js`. Also
   dropped a dead `if (import.meta.url === ...) runDaemon()` bootstrap
   line, confirmed via grep that `daemon.js` is never executed directly.
9. **`llm.js` mixes** subprocess spawning with pure text utilities
   (`extractText`, `parseJsonReply`) that have zero dependency on it.
10. ~~**`config.locale` is honored only by the TUI**, every LLM prompt
    in the core layer (`learn.js`, `insight.js`, `organize.js`,
    `split.js`) is hardcoded Korean regardless of locale setting~~
    **FIXED.** `config.js`'s new `contentLocale()`
    (`loadConfig().locale === 'ko' ? 'ko' : 'en'`, same fallback
    `i18n.js`'s own `getLocale()` uses) is now read by all four; each
    hardcoded-Korean prompt/error string gained an English branch
    alongside the original (unchanged) Korean one. A locale switch now
    affects generated *content* (auto-tag titles/summaries,
    classification reasons, digest narrative, KNOWLEDGE.md text, split
    labels) the same way it already affected UI chrome, not just the
    screen around it.
