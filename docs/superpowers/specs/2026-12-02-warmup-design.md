# Account Warm-up — Design

## Intent & why

New accounts (and accounts that have been idle or recently flagged) look
suspicious to Instagram if the first thing they do is send DMs or post
comments. "Warm-up" lets a connected account behave like an ordinary human
for a chosen stretch of time — scrolling reels, liking things, checking
stories, browsing explore, visiting profiles, following/unfollowing —
before it's put to work on DM/Comment campaigns. The goal is to reduce the
chance of a connected account getting flagged or checkpointed.

## Goals

- A new "Warm Up" section in the sidebar, next to DM Bot / Comment Bot.
- Pick the connected account, set a duration (minutes), hit Start.
- For that duration, the app drives the account's browser session through
  a randomized mix of human-like activities, with human-like pauses
  between them.
- Stops automatically when the timer runs out, or earlier if the user hits
  Stop, or if a login wall / checkpoint is hit.
- A simple log/status view: running or not, time remaining, a short feed
  of what it's been doing ("liked a reel", "viewed a story", "followed
  @x").

## Non-goals

- No targeting ("warm up by visiting these specific profiles"). Warm-up
  picks randomly; it isn't a campaign with a target list.
- No analytics/reporting beyond a simple activity log (no success-rate
  dashboards, no historical charts).
- No scheduling ("run warm-up every day at 9am") in this pass — manual
  start/stop with a duration only.

## Anti-goals (would make this a failure even if it technically works)

- Looking mechanical: fixed intervals, identical action order, or no
  variance in timing would defeat the purpose. Randomization in both
  action choice and pacing is load-bearing, not a nice-to-have.
- Colliding with existing campaigns: warm-up and a DM/Comment campaign
  must never run concurrently on the same Instagram session (see
  Constraints).
- A warm-up run that silently fails and reports "running" while actually
  stuck/crashed.

## Constraints

- **One browser context per session at a time.** `launchPersistentContext`
  locks the profile directory on disk; a session can't have two Playwright
  contexts open simultaneously. So: if a DM/Comment campaign is
  `RUNNING`/`QUEUED` for a session, warm-up can't start on it, and vice
  versa. Enforced server-side (not just hidden in the UI). This also
  covers `connectInstagram` (reconnect) — it opens a context on the same
  profile dir, so it must be blocked while a warm-up is `RUNNING` on that
  session, same as it already should be blocked by a running campaign.
- **Warm-up runs headless**, same as `runInteraction` in
  `automationEngine.ts` (not visible like `connectInstagram`'s login flow).
  No browser window pops up or sits open for the duration; same stealth
  setup either way.
- **In-process loop state doesn't survive a backend restart.** `jobWorker.ts`
  already handles this for jobs (`startWorker()` resets stuck `RUNNING`
  jobs to `QUEUED` and kills orphaned `ms-playwright` processes on boot).
  Warm-up needs the equivalent: on boot, any `WarmupSession` still
  `RUNNING` has no loop actually driving it anymore, so mark it `STOPPED`
  (not `COMPLETED` — it didn't finish, it was interrupted) and let the
  same orphan-browser cleanup catch its process. Otherwise a restart mid
  warm-up leaves a row stuck `RUNNING` forever with nothing behind it —
  exactly the "silently fails and reports running" anti-goal above.
- Reuses the existing stealth/launch setup (`launchContext`-style logic,
  persistent profile, encrypted storage state) — no second browser
  automation stack.
- Reuses `humanScroll` / `humanClick` style helpers already in
  `automationEngine.ts` rather than duplicating randomized-mouse logic.
- SQLite (via Prisma) is the datastore, same as everything else.

## Approaches considered

- **A — Extend Campaign/JobQueue.** Add `WARMUP` as a campaign type and
  have the job worker generate jobs for it. Rejected: `JobQueue` rows are
  shaped around "one message to one target" (`interactionId`, `message`),
  neither of which means anything for warm-up. Would need dummy/fake
  fields and awkward logic to turn a timer into fake job rows. Also the
  worker's hourly-limit/cooldown logic solves a different problem
  (rate-limiting discrete outreach) that doesn't apply here.
- **B — Standalone warm-up session (chosen).** A new table and a small
  dedicated loop, independent of `JobQueue`. Launches the same kind of
  browser context, runs a randomized activity loop for the configured
  duration, updates its own status/log, and stops itself. Clean fit for
  "do human things for N minutes," reuses the browser/stealth
  infrastructure without forcing it through job-queue semantics built for
  something else.

## Decided design (approach B)

### Data model

New Prisma model:

```prisma
model WarmupSession {
  id          String    @id @default(cuid())
  userId      String
  sessionId   String                // InstagramSession this runs on
  durationMin Int
  status      String    @default("RUNNING") // RUNNING | COMPLETED | STOPPED | FAILED
  startedAt   DateTime  @default(now())
  endedAt     DateTime?
  activityLog String    @default("[]") // JSON array of {time, action, detail}
  user        User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  session     InstagramSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)
}
```

`InstagramSession` and `User` get a `warmupSessions WarmupSession[]` back-relation.

### Backend: warm-up engine

New file `backend/src/services/warmupEngine.ts`:

- `startWarmup(userId, sessionId, durationMin)`:
  - Checks no `Campaign` with that `sessionId` is `RUNNING`/`QUEUED`, and
    no other `WarmupSession` for that `sessionId` is `RUNNING`. Rejects
    with a clear error if so.
  - Creates the `WarmupSession` row, launches the persistent browser
    context headless (same helper as `automationEngine.ts`'s
    `launchContext`, refactored to be shared rather than duplicated).
  - Kicks off an async loop (not the 5s poll worker — its own
    `setInterval`/loop tied to this session) that:
    1. Picks a random action from the activity set (see below).
    2. Runs it with human-like pacing (reusing `humanScroll`/`humanClick`).
    3. Appends a one-line entry to `activityLog`.
    4. Sleeps a randomized gap (e.g. 5–20s) before the next action.
    5. Stops when elapsed time ≥ `durationMin`, or on `detectChallenge`
       (reusing the existing login-wall/CAPTCHA detector — on trip, marks
       `FAILED` and closes the browser, same as the campaign engine does).
  - On natural completion: status `COMPLETED`, `endedAt` set, context closed.
- `stopWarmup(warmupSessionId)`: signals the loop to stop early, marks
  `STOPPED`, closes the browser context.
- `recoverStaleWarmups()`: called from `startWorker()` on backend boot,
  alongside the existing job/orphan-browser recovery. Marks any
  `WarmupSession` still `RUNNING` as `STOPPED` (it was interrupted by the
  restart, not completed) — the orphaned-process cleanup already in
  `jobWorker.ts` catches the leftover browser.

### Reciprocal exclusion (the "and vice versa" side)

The checks above cover warm-up refusing to start while a campaign is
active. The other direction needs the same guard added at each existing
entry point that opens a context on the session's profile dir:

- `campaignController.ts`'s `createCampaign` and `resumeCampaign`: reject
  if a `WarmupSession` for that session's `sessionId` is `RUNNING`.
- `instagramController.ts`'s `connectInstagram` (reconnect flow): reject
  if a `WarmupSession` for that `userId`'s active session is `RUNNING`.

**Activity set** (randomly chosen each tick):
- Scroll reels + like one — go to `/reels/`, scroll a few, like the
  current reel some of the time (not every time — a human doesn't like
  everything).
- View a story — open the logged-in account's story tray and watch 2-3
  stories with a pause each.
- Browse explore — go to `/explore/`, scroll, occasionally open a post.
- Visit a random profile — from whatever's visible on the explore/reels
  page, click into a profile, scroll their grid briefly.
- Follow/unfollow — on a visited profile, occasionally (low probability)
  follow; occasionally unfollow one of the small number of accounts this
  session itself followed during warm-up (never touches
  pre-existing follows).

Exact selectors/navigation for each (reels, stories, explore, profile
grid, follow button) are left to the builder — same trial-and-error
selector style already used in `automationEngine.ts`.

### Backend: API

New `backend/src/controllers/warmupController.ts` + `routes/warmupRoutes.ts`,
mounted at `/api/warmup`:

- `POST /api/warmup/start` — `{ userId, sessionId, durationMin }` → starts.
- `POST /api/warmup/stop` — `{ warmupSessionId }` → stops early.
- `GET /api/warmup/status/:sessionId` — latest/active `WarmupSession` for
  that Instagram session: status, time remaining, activity log.

### Frontend

- Add a `Warm Up` nav item (sidebar, between Comment Bot and Settings),
  icon e.g. `Sparkles` or `Flame` from lucide-react, following the same
  `navItems`/`tab` pattern already in `page.tsx`.
- New tab content: pick connected session (there's currently only ever
  one active session shown, so this can just use the existing `session`
  state), a duration input/slider, Start/Stop button, a live status card
  (time remaining, ticking down) and a scrolling activity log list below
  it, polling `GET /api/warmup/status/:sessionId` on the same 8s interval
  pattern already used for campaigns.
- If a DM/Comment campaign is active on the session, show the Start
  button disabled with a short explanatory note instead of letting the
  request round-trip and fail.

### What's left to the builder

- Exact Playwright selectors/navigation flow for each activity (reels,
  stories, explore, profile visits, follow/unfollow) — same discovery
  process already used for the comment/DM bots.
- Exact randomized timing ranges within the human-pacing spirit already
  established in the codebase.
- Icon choice for the nav item.
- Whether the activity log is capped at some length (e.g. last 50 entries)
  to keep the JSON column small — builder's call, sensible default is fine.
