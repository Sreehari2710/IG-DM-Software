# Account Warm-up Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a connected Instagram account run a timed, randomized "look human" session (scroll reels + like, view stories, browse explore, visit profiles, follow/unfollow) that cannot overlap with a DM/Comment campaign on the same account.

**Architecture:** A new `WarmupSession` table and a standalone `warmupEngine` service, independent of the existing `JobQueue`/worker. It reuses the existing Playwright launch/stealth setup and human-interaction helpers (extracted into shared modules so both the warm-up engine and the existing comment/DM engine use the same code), and a shared `isSessionBusy` guard enforces the bidirectional exclusion between warm-up and campaigns (and reconnect). New `/api/warmup` endpoints and a new sidebar tab in the frontend drive it.

**Tech Stack:** Node/TypeScript (backend, Express, Prisma/SQLite), Playwright + playwright-extra + stealth plugin, Next.js/React (frontend). Vitest is added for backend unit tests (none exist yet in this repo).

**Spec:** `docs/superpowers/specs/2026-12-02-warmup-design.md`

## Global Constraints

- Warm-up runs **headless** (decided over the design's open question) — never a visible browser window.
- Mutual exclusion is **bidirectional**: warm-up blocks campaign create/resume and Instagram reconnect on the same session, and an active campaign/reconnect-in-progress blocks warm-up starting. All four entry points share one guard function.
- Activity choice is **randomized** each tick from: scroll reels + like, view stories, browse explore, visit a random profile, follow/unfollow. No fixed order.
- `activityLog` is capped at the most recent 50 entries (keeps the JSON column bounded).
- On backend boot, any `WarmupSession` left `RUNNING` from a previous process must be marked `STOPPED` (no loop survives a restart — same problem `jobWorker.ts` already solves for jobs).
- No existing backend code has unit tests. This plan adds Vitest and tests the new pure/DB logic (guards, recovery, log capping, duration validation, challenge-detection stop). The actual Playwright page-interaction code (selectors, navigation) follows the existing untested convention in `automationEngine.ts` and is verified by manually running the feature against a real session, not by automated tests.
- The frontend has no test framework configured; the frontend task is verified by running the app, not by automated tests — consistent with the rest of `page.tsx`.

## Review Focus

- Starting warm-up while a campaign is `QUEUED` *or* `RUNNING` on the same session must be blocked — not just one of the two statuses. → Task 3.
- A duration of 0 or a negative number of minutes must be rejected before a session row is created or a browser is launched. → Task 6.
- A login-wall/CAPTCHA detected mid-warmup must stop the loop and mark the session `FAILED` immediately, not keep going until the timer runs out. → Task 5.
- Stopping a warm-up session that doesn't exist or already ended must return a clean error, not throw. → Task 6.
- A backend restart while a warm-up is `RUNNING` must not leave the row stuck `RUNNING` forever with nothing behind it. → Task 4.

---

## File Structure

Backend:
- Modify `backend/prisma/schema.prisma` — add `WarmupSession` model + back-relations.
- Create `backend/src/services/browserContext.ts` — `launchContext` + `runSelfHealingInstaller`, extracted from `automationEngine.ts`.
- Create `backend/src/services/humanActions.ts` — `sleep`, `randomBetween`, `humanType`, `humanScroll`, `humanClick`, `detectChallenge`, extracted from `automationEngine.ts`.
- Modify `backend/src/services/automationEngine.ts` — import from the two new modules instead of defining locally; behavior unchanged.
- Create `backend/src/services/sessionGuard.ts` — `isSessionBusy(sessionId): Promise<string | null>`.
- Create `backend/src/services/warmupEngine.ts` — `startWarmup`, `stopWarmup`, `recoverStaleWarmups`, `appendActivityLog`, `pickRandomActivity`, `shouldContinue`, the 5 activity implementations, the running loop.
- Create `backend/src/controllers/warmupController.ts` — `startWarmupHandler`, `stopWarmupHandler`, `getWarmupStatus`.
- Create `backend/src/routes/warmupRoutes.ts`.
- Modify `backend/src/index.ts` — mount `/api/warmup`.
- Modify `backend/src/services/jobWorker.ts` — call `recoverStaleWarmups()` from `startWorker()`.
- Modify `backend/src/controllers/campaignController.ts` — `createCampaign` and `resumeCampaign` call `isSessionBusy`.
- Modify `backend/src/controllers/instagramController.ts` — `connectInstagram` calls `isSessionBusy`.
- Create `backend/package.json` scripts — add `"test": "vitest run"`, add `vitest` devDependency.

Frontend:
- Modify `frontend/src/app/page.tsx` — nav item, `warmup` tab, types, polling, start/stop UI.

---

### Task 1: Prisma schema — WarmupSession model

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Test: `backend/src/services/__tests__/warmupSchema.test.ts`

**Interfaces:**
- Produces: Prisma model `WarmupSession { id, userId, sessionId, durationMin, status, startedAt, endedAt, activityLog }`, reachable as `prisma.warmupSession`. `User.warmupSessions` and `InstagramSession.warmupSessions` back-relations.

- [ ] **Step 1: Write the failing test**

```typescript
// backend/src/services/__tests__/warmupSchema.test.ts
import { describe, it, expect } from 'vitest';
import prisma from '../../lib/prisma.js';

describe('WarmupSession schema', () => {
  it('round-trips a row through the Prisma client', async () => {
    await expect(prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: `wtest-${Date.now()}@x.com`, name: 'T', password: 'x' } });
      const session = await tx.instagramSession.create({ data: { userId: user.id, instagramUsername: 'wtest' } });
      const warmup = await tx.warmupSession.create({
        data: { userId: user.id, sessionId: session.id, durationMin: 10 },
      });
      expect(warmup.status).toBe('RUNNING');
      expect(warmup.activityLog).toBe('[]');
      throw new Error('rollback'); // discard all writes
    })).rejects.toThrow('rollback');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run src/services/__tests__/warmupSchema.test.ts`
Expected: FAIL — `prisma.warmupSession` is undefined (model doesn't exist yet).

- [ ] **Step 3: Add the `WarmupSession` model to `backend/prisma/schema.prisma`**

Add exactly the model from the spec:

```prisma
model WarmupSession {
  id          String    @id @default(cuid())
  userId      String
  sessionId   String
  durationMin Int
  status      String    @default("RUNNING")
  startedAt   DateTime  @default(now())
  endedAt     DateTime?
  activityLog String    @default("[]")
  user        User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  session     InstagramSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)
}
```

Add `warmupSessions WarmupSession[]` to both `User` and `InstagramSession` models.

Run `cd backend && npx prisma db push && npx prisma generate` to apply the schema to `dev.db` and regenerate the client.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && npx vitest run src/services/__tests__/warmupSchema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/prisma/schema.prisma backend/src/services/__tests__/warmupSchema.test.ts backend/package.json
git commit -m "feat: add WarmupSession model"
```

---

### Task 2: Extract shared browser-launch and human-interaction helpers

**Files:**
- Create: `backend/src/services/browserContext.ts`
- Create: `backend/src/services/humanActions.ts`
- Modify: `backend/src/services/automationEngine.ts:1-191` (remove the extracted code, import instead)
- Test: `backend/src/services/__tests__/browserContext.test.ts`
- Test: `backend/src/services/__tests__/humanActions.test.ts`

**Interfaces:**
- Produces (`browserContext.ts`): `launchContext(session: { browserProfilePath: string | null; storageStatePath: string | null; proxyUrl: string | null }, headless: boolean, profilesDir: string): Promise<BrowserContext>`. (Add a `profilesDir` parameter so the function doesn't need module-level state duplicated across callers — pass `PROFILES_DIR` at each call site.)
- Produces (`humanActions.ts`): `sleep(ms: number): Promise<void>`, `randomBetween(min: number, max: number): number`, `humanType(page, selector, text): Promise<void>`, `humanScroll(page): Promise<void>`, `humanClick(page, selector): Promise<void>`, `detectChallenge(page): Promise<boolean>`.
- Consumes: none (this is a pure extraction of existing code in `automationEngine.ts`).

- [ ] **Step 1: Write the failing tests**

```typescript
// backend/src/services/__tests__/humanActions.test.ts
import { describe, it, expect } from 'vitest';
import { randomBetween, detectChallenge } from '../humanActions.js';

describe('randomBetween', () => {
  it('always returns a value within [min, max] inclusive', () => {
    for (let i = 0; i < 200; i++) {
      const v = randomBetween(5, 10);
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThanOrEqual(10);
    }
  });
});

describe('detectChallenge', () => {
  it('returns true when the URL contains /challenge/', async () => {
    const page = { url: () => 'https://www.instagram.com/challenge/abc', $: async () => null } as any;
    expect(await detectChallenge(page)).toBe(true);
  });

  it('returns false for an ordinary feed URL with no login form present', async () => {
    const page = { url: () => 'https://www.instagram.com/reels/', $: async () => null } as any;
    expect(await detectChallenge(page)).toBe(false);
  });
});
```

```typescript
// backend/src/services/__tests__/browserContext.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const launchPersistentContext = vi.fn().mockResolvedValue({ fake: 'context' });
vi.mock('playwright-extra', () => ({
  chromium: { use: vi.fn(), launchPersistentContext },
}));
vi.mock('puppeteer-extra-plugin-stealth', () => ({ default: vi.fn() }));

import { launchContext } from '../browserContext.js';

describe('launchContext', () => {
  beforeEach(() => launchPersistentContext.mockClear());

  it('passes the requested headless flag through to Playwright', async () => {
    await launchContext({ browserProfilePath: '/tmp/p', storageStatePath: null, proxyUrl: null }, true, '/tmp/profiles');
    expect(launchPersistentContext).toHaveBeenCalledWith('/tmp/p', expect.objectContaining({ headless: true }));
  });

  it('sets a proxy option when proxyUrl is provided', async () => {
    await launchContext({ browserProfilePath: '/tmp/p', storageStatePath: null, proxyUrl: 'http://x:1' }, true, '/tmp/profiles');
    expect(launchPersistentContext).toHaveBeenCalledWith('/tmp/p', expect.objectContaining({ proxy: { server: 'http://x:1' } }));
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx vitest run src/services/__tests__/humanActions.test.ts src/services/__tests__/browserContext.test.ts`
Expected: FAIL — modules don't exist yet.

- [ ] **Step 3: Create `humanActions.ts` and `browserContext.ts`, move code out of `automationEngine.ts`**

Move `sleep`, `randomBetween`, `humanType`, `humanScroll`, `humanClick`, `detectChallenge` verbatim (current bodies, lines 68-122 of `automationEngine.ts`) into `humanActions.ts`, exported.

Move `runSelfHealingInstaller` and `launchContext` (lines 25-191) into `browserContext.ts`, exported, with `launchContext`'s signature extended to take `profilesDir: string` as a third parameter instead of reading a module-level `PROFILES_DIR` constant (so both call sites pass their own).

Update `automationEngine.ts` to `import { sleep, randomBetween, humanType, humanScroll, humanClick, detectChallenge } from './humanActions.js'` and `import { launchContext } from './browserContext.js'`, removing the now-duplicated local definitions and updating the one `launchContext(session, isHeadless)` call site in `runInteraction` to `launchContext(session, isHeadless, PROFILES_DIR)`.

- [ ] **Step 4: Run tests to verify they pass, then run the existing backend build**

Run: `cd backend && npx vitest run src/services/__tests__/humanActions.test.ts src/services/__tests__/browserContext.test.ts`
Expected: PASS

Run: `cd backend && npm run build`
Expected: compiles cleanly (confirms `automationEngine.ts` still type-checks against the extracted modules).

- [ ] **Step 5: Commit**

```bash
git add backend/src/services/browserContext.ts backend/src/services/humanActions.ts backend/src/services/automationEngine.ts backend/src/services/__tests__
git commit -m "refactor: extract shared browser-launch and human-interaction helpers"
```

---

### Task 3: Session busy guard

**Files:**
- Create: `backend/src/services/sessionGuard.ts`
- Test: `backend/src/services/__tests__/sessionGuard.test.ts`

**Interfaces:**
- Produces: `isSessionBusy(sessionId: string): Promise<string | null>` — returns `null` when free, or a human-readable reason string when a `Campaign` (`status` in `QUEUED`/`RUNNING`) or a `WarmupSession` (`status === 'RUNNING'`) already occupies that `sessionId`.
- Consumes: `prisma` from `../lib/prisma.js`.

- [ ] **Step 1: Write the failing test**

```typescript
// backend/src/services/__tests__/sessionGuard.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const campaignFindFirst = vi.fn();
const warmupFindFirst = vi.fn();
vi.mock('../../lib/prisma.js', () => ({
  default: {
    campaign: { findFirst: campaignFindFirst },
    warmupSession: { findFirst: warmupFindFirst },
  },
}));

import { isSessionBusy } from '../sessionGuard.js';

describe('isSessionBusy', () => {
  beforeEach(() => { campaignFindFirst.mockReset(); warmupFindFirst.mockReset(); });

  it('returns null when nothing is running on the session', async () => {
    campaignFindFirst.mockResolvedValue(null);
    warmupFindFirst.mockResolvedValue(null);
    expect(await isSessionBusy('s1')).toBeNull();
  });

  it('returns a reason when a campaign is RUNNING', async () => {
    campaignFindFirst.mockResolvedValue({ id: 'c1', status: 'RUNNING' });
    warmupFindFirst.mockResolvedValue(null);
    expect(await isSessionBusy('s1')).toMatch(/campaign/i);
  });

  it('returns a reason when a campaign is QUEUED', async () => {
    campaignFindFirst.mockResolvedValue({ id: 'c1', status: 'QUEUED' });
    warmupFindFirst.mockResolvedValue(null);
    expect(await isSessionBusy('s1')).toMatch(/campaign/i);
  });

  it('returns a reason when a warm-up is RUNNING', async () => {
    campaignFindFirst.mockResolvedValue(null);
    warmupFindFirst.mockResolvedValue({ id: 'w1', status: 'RUNNING' });
    expect(await isSessionBusy('s1')).toMatch(/warm-up/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run src/services/__tests__/sessionGuard.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `isSessionBusy` in `backend/src/services/sessionGuard.ts`**

Query `prisma.campaign.findFirst({ where: { sessionId, status: { in: ['QUEUED', 'RUNNING'] } } })` first; if found, return `"A DM/Comment campaign is currently running on this account."`. Otherwise query `prisma.warmupSession.findFirst({ where: { sessionId, status: 'RUNNING' } })`; if found, return `"Warm-up is currently running on this account."`. Otherwise return `null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && npx vitest run src/services/__tests__/sessionGuard.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/src/services/sessionGuard.ts backend/src/services/__tests__/sessionGuard.test.ts
git commit -m "feat: add isSessionBusy mutual-exclusion guard"
```

---

### Task 4: Warm-up DB logic — activity log, activity picker, stale-session recovery

**Files:**
- Create: `backend/src/services/warmupEngine.ts` (DB/pure-logic portion only; orchestration comes in Task 5)
- Modify: `backend/src/services/jobWorker.ts:154-172` (`startWorker`)
- Test: `backend/src/services/__tests__/warmupEngine.test.ts`

**Interfaces:**
- Produces: `appendActivityLog(current: string, entry: { time: string; action: string; detail: string }): string` (JSON string in, JSON string out, capped at the most recent 50 entries). `pickRandomActivity(rng?: () => number): 'REELS' | 'STORY' | 'EXPLORE' | 'PROFILE' | 'FOLLOW_UNFOLLOW'` (optional injectable RNG for deterministic tests). `shouldContinue(session: { startedAt: Date; durationMin: number }, now: Date, stopped: boolean): boolean`. `recoverStaleWarmups(): Promise<void>`.
- Consumes: `prisma` from `../lib/prisma.js`.

- [ ] **Step 1: Write the failing tests**

```typescript
// backend/src/services/__tests__/warmupEngine.test.ts (part 1)
import { describe, it, expect, vi, beforeEach } from 'vitest';

const updateMany = vi.fn().mockResolvedValue({ count: 0 });
vi.mock('../../lib/prisma.js', () => ({
  default: { warmupSession: { updateMany } },
}));

import { appendActivityLog, pickRandomActivity, shouldContinue, recoverStaleWarmups } from '../warmupEngine.js';

describe('appendActivityLog', () => {
  it('adds the new entry and keeps only the most recent 50', () => {
    const existing = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ time: String(i), action: 'REELS', detail: 'x' })));
    const result = JSON.parse(appendActivityLog(existing, { time: '50', action: 'STORY', detail: 'y' }));
    expect(result.length).toBe(50);
    expect(result[result.length - 1]).toEqual({ time: '50', action: 'STORY', detail: 'y' });
    expect(result[0].time).toBe('1'); // oldest (time "0") was dropped
  });
});

describe('pickRandomActivity', () => {
  it('only ever returns one of the five known actions', () => {
    const valid = ['REELS', 'STORY', 'EXPLORE', 'PROFILE', 'FOLLOW_UNFOLLOW'];
    for (let i = 0; i < 100; i++) {
      expect(valid).toContain(pickRandomActivity());
    }
  });
});

describe('shouldContinue', () => {
  it('returns false once elapsed time reaches durationMin', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:10:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, false)).toBe(false);
  });

  it('returns true while still within durationMin and not stopped', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:05:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, false)).toBe(true);
  });

  it('returns false when stopped is true even if time remains', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:01:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, true)).toBe(false);
  });
});

describe('recoverStaleWarmups', () => {
  it('marks all RUNNING warm-ups as STOPPED with an endedAt', async () => {
    await recoverStaleWarmups();
    expect(updateMany).toHaveBeenCalledWith({
      where: { status: 'RUNNING' },
      data: expect.objectContaining({ status: 'STOPPED', endedAt: expect.any(Date) }),
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx vitest run src/services/__tests__/warmupEngine.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the four functions in `backend/src/services/warmupEngine.ts`**

`appendActivityLog`: `JSON.parse` the current string (default `[]` on parse failure), push the entry, `slice(-50)`, `JSON.stringify` the result.

`pickRandomActivity(rng = Math.random)`: index into the fixed 5-element array with `Math.floor(rng() * 5)`.

`shouldContinue`: `if (stopped) return false; const elapsedMin = (now.getTime() - session.startedAt.getTime()) / 60000; return elapsedMin < session.durationMin;`.

`recoverStaleWarmups`: `await prisma.warmupSession.updateMany({ where: { status: 'RUNNING' }, data: { status: 'STOPPED', endedAt: new Date() } });` with a `console.log` on count > 0, mirroring the existing job-recovery log line.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx vitest run src/services/__tests__/warmupEngine.test.ts`
Expected: PASS

- [ ] **Step 5: Wire `recoverStaleWarmups` into backend boot**

In `backend/src/services/jobWorker.ts`, inside `startWorker()`, after the existing `jobQueue.updateMany` recovery block, add `await recoverStaleWarmups();` (import from `./warmupEngine.js`). No new test — covered by Step 4's unit test of the function itself; this wiring is a one-line call verified by the `npm run build` type-check.

Run: `cd backend && npm run build`
Expected: compiles cleanly.

- [ ] **Step 6: Commit**

```bash
git add backend/src/services/warmupEngine.ts backend/src/services/jobWorker.ts backend/src/services/__tests__/warmupEngine.test.ts
git commit -m "feat: add warm-up activity log, activity picker, and stale-session recovery"
```

---

### Task 5: Warm-up orchestration and activity implementations

**Files:**
- Modify: `backend/src/services/warmupEngine.ts` (add orchestration on top of Task 4's logic)
- Test: `backend/src/services/__tests__/warmupOrchestration.test.ts`

**Interfaces:**
- Consumes (from Task 4, same file): `appendActivityLog`, `pickRandomActivity`, `shouldContinue`. Consumes `launchContext` from `./browserContext.js`, `detectChallenge`/`humanScroll`/`humanClick` from `./humanActions.js`, `isSessionBusy` from `./sessionGuard.js`.
- Produces: `startWarmup(userId: string, sessionId: string, durationMin: number): Promise<{ id: string } | { error: string }>`, `stopWarmup(warmupSessionId: string): Promise<{ success: true } | { error: string }>`.

- [ ] **Step 1: Write the failing tests**

```typescript
// backend/src/services/__tests__/warmupOrchestration.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const isSessionBusy = vi.fn();
vi.mock('../sessionGuard.js', () => ({ isSessionBusy }));

const warmupCreate = vi.fn();
const warmupUpdate = vi.fn().mockResolvedValue({});
const warmupFindUnique = vi.fn();
const sessionFindUnique = vi.fn();
vi.mock('../../lib/prisma.js', () => ({
  default: {
    warmupSession: { create: warmupCreate, update: warmupUpdate, updateMany: vi.fn(), findUnique: warmupFindUnique },
    instagramSession: { findUnique: sessionFindUnique },
  },
}));

const detectChallenge = vi.fn().mockResolvedValue(false);
vi.mock('../humanActions.js', () => ({
  detectChallenge, humanScroll: vi.fn(), humanClick: vi.fn(), sleep: vi.fn().mockResolvedValue(undefined), randomBetween: () => 1,
}));

const newPage = vi.fn().mockResolvedValue({ goto: vi.fn(), url: () => 'https://www.instagram.com/reels/' });
const close = vi.fn().mockResolvedValue(undefined);
vi.mock('../browserContext.js', () => ({
  launchContext: vi.fn().mockResolvedValue({ newPage, close }),
}));

import { startWarmup, stopWarmup } from '../warmupEngine.js';

describe('startWarmup', () => {
  beforeEach(() => { isSessionBusy.mockReset(); warmupCreate.mockReset(); sessionFindUnique.mockReset(); });

  it('refuses to start when isSessionBusy returns a reason', async () => {
    isSessionBusy.mockResolvedValue('A DM/Comment campaign is currently running on this account.');
    const result = await startWarmup('u1', 's1', 10);
    expect(result).toEqual({ error: 'A DM/Comment campaign is currently running on this account.' });
    expect(warmupCreate).not.toHaveBeenCalled();
  });

  it('refuses a non-positive duration before touching the session guard', async () => {
    const result = await startWarmup('u1', 's1', 0);
    expect(result).toEqual({ error: 'durationMin must be a positive number.' });
    expect(isSessionBusy).not.toHaveBeenCalled();
  });
});

describe('stopWarmup', () => {
  it('returns an error when the warm-up session does not exist', async () => {
    warmupFindUnique.mockResolvedValue(null);
    const result = await stopWarmup('missing-id');
    expect(result).toEqual({ error: 'Warm-up session not found.' });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx vitest run src/services/__tests__/warmupOrchestration.test.ts`
Expected: FAIL — `startWarmup`/`stopWarmup` not defined.

- [ ] **Step 3: Implement `startWarmup`, `stopWarmup`, the run loop, and the 5 activity implementations**

`startWarmup(userId, sessionId, durationMin)`:
1. If `durationMin <= 0`, return `{ error: 'durationMin must be a positive number.' }` without calling `isSessionBusy`.
2. Call `isSessionBusy(sessionId)`; if it returns a string, return `{ error: <that string> }`.
3. Load the `InstagramSession` row (for `browserProfilePath`/`storageStatePath`/`proxyUrl`); create the `WarmupSession` row via `prisma.warmupSession.create`.
4. Fire-and-forget an async loop function (`runWarmupLoop(warmup.id, session)` — do not `await` it in the request handler path) that: calls `launchContext(session, true, PROFILES_DIR)`, opens a page, then while `shouldContinue(...)` is true: checks `detectChallenge(page)` (if true: `prisma.warmupSession.update(... status: 'FAILED', endedAt: new Date())`, close context, stop looping); otherwise calls `pickRandomActivity()`, runs the matching activity implementation (see below), appends to the log via `appendActivityLog` + `prisma.warmupSession.update`, sleeps a random gap (reuse `randomBetween(5000, 20000)` via `sleep`). On natural loop exit (duration elapsed or manually stopped), set `status: 'COMPLETED'` (or leave as `STOPPED` if a stop was requested — track this with an in-memory `Set<string>` of stopped ids, same pattern as the stale-recovery flag), set `endedAt`, close the context.
5. Return `{ id: warmup.id }` immediately (the loop keeps running in the background).

`stopWarmup(warmupSessionId)`: look up the row via `prisma.warmupSession.findUnique`; if missing, return `{ error: 'Warm-up session not found.' }`. Otherwise add the id to the in-memory stopped-ids set (read by the loop's `shouldContinue` check) and return `{ success: true }`. The loop itself performs the DB update to `STOPPED` and context close once it next checks `shouldContinue`.

Activity implementations (`runReelsActivity`, `runStoryActivity`, `runExploreActivity`, `runProfileActivity`, `runFollowUnfollowActivity`, each `(page) => Promise<string>` returning a short detail string for the log): navigate to the relevant Instagram URL (`/reels/`, feed for stories, `/explore/`, a profile link discovered on the current page, a profile's follow button), call `humanScroll`/`humanClick` as appropriate, wrapped in `try/catch` returning a `"failed: ..."` detail string on error rather than throwing (a failed warm-up tick should not kill the whole session). Exact selectors are left to the builder per the spec.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx vitest run src/services/__tests__/warmupOrchestration.test.ts`
Expected: PASS

- [ ] **Step 5: Manual verification**

Start the dev app, connect a real Instagram test account, call `POST /api/warmup/start` with a short `durationMin` (e.g. 1) via curl/Postman, and confirm in the logs/`activityLog` that it performs a few randomized actions and then stops on its own. Confirm `POST /api/warmup/stop` ends it early.

- [ ] **Step 6: Commit**

```bash
git add backend/src/services/warmupEngine.ts backend/src/services/__tests__/warmupOrchestration.test.ts
git commit -m "feat: add warm-up orchestration loop and activity implementations"
```

---

### Task 6: Warm-up API endpoints

**Files:**
- Create: `backend/src/controllers/warmupController.ts`
- Create: `backend/src/routes/warmupRoutes.ts`
- Modify: `backend/src/index.ts:30-33`
- Test: `backend/src/controllers/__tests__/warmupController.test.ts`

**Interfaces:**
- Consumes: `startWarmup`, `stopWarmup` from `../services/warmupEngine.js`; `prisma` for the status lookup.
- Produces: Express handlers `startWarmupHandler`, `stopWarmupHandler`, `getWarmupStatus`, mounted at `POST /api/warmup/start`, `POST /api/warmup/stop`, `GET /api/warmup/status/:sessionId`.

- [ ] **Step 1: Write the failing tests**

```typescript
// backend/src/controllers/__tests__/warmupController.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const startWarmup = vi.fn();
const stopWarmup = vi.fn();
vi.mock('../../services/warmupEngine.js', () => ({ startWarmup, stopWarmup }));

const findFirst = vi.fn();
vi.mock('../../lib/prisma.js', () => ({ default: { warmupSession: { findFirst } } }));

import { startWarmupHandler, stopWarmupHandler, getWarmupStatus } from '../warmupController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('startWarmupHandler', () => {
  beforeEach(() => startWarmup.mockReset());

  it('returns 400 when a required field is missing', async () => {
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 409 with the reason when the engine reports a conflict', async () => {
    startWarmup.mockResolvedValue({ error: 'Warm-up is currently running on this account.' });
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1', sessionId: 's1', durationMin: 10 } } as any, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});

describe('stopWarmupHandler', () => {
  it('returns 404 when the engine reports the session was not found', async () => {
    stopWarmup.mockResolvedValue({ error: 'Warm-up session not found.' });
    const res = mockRes();
    await stopWarmupHandler({ body: { warmupSessionId: 'missing' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('getWarmupStatus', () => {
  it('returns connected: false shaped response when no session exists', async () => {
    findFirst.mockResolvedValue(null);
    const res = mockRes();
    await getWarmupStatus({ params: { sessionId: 's1' } } as any, res);
    expect(res.json).toHaveBeenCalledWith({ active: false });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx vitest run src/controllers/__tests__/warmupController.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the controller and routes**

`startWarmupHandler(req, res)`: destructure `{ userId, sessionId, durationMin }`; if any is missing, `res.status(400).json({ error: '...' })`. Otherwise call `startWarmup`; if the result has `.error`, `res.status(409).json({ error: result.error })`; else `res.status(201).json(result)`.

`stopWarmupHandler(req, res)`: destructure `{ warmupSessionId }` from body; call `stopWarmup`; if `.error`, `res.status(404).json({ error: result.error })`; else `res.json(result)`.

`getWarmupStatus(req, res)`: `prisma.warmupSession.findFirst({ where: { sessionId: req.params.sessionId }, orderBy: { startedAt: 'desc' } })`; if none, `res.json({ active: false })`; else `res.json({ active: row.status === 'RUNNING', status: row.status, startedAt: row.startedAt, durationMin: row.durationMin, activityLog: JSON.parse(row.activityLog) })`.

`backend/src/routes/warmupRoutes.ts`: an Express `Router` with `router.post('/start', startWarmupHandler)`, `router.post('/stop', stopWarmupHandler)`, `router.get('/status/:sessionId', getWarmupStatus)`.

In `backend/src/index.ts`, add `import warmupRoutes from './routes/warmupRoutes.js';` and `app.use('/api/warmup', warmupRoutes);` alongside the other route mounts.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx vitest run src/controllers/__tests__/warmupController.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/src/controllers/warmupController.ts backend/src/routes/warmupRoutes.ts backend/src/index.ts backend/src/controllers/__tests__/warmupController.test.ts
git commit -m "feat: add warm-up API endpoints"
```

---

### Task 7: Reciprocal exclusion in campaign create/resume and Instagram reconnect

**Files:**
- Modify: `backend/src/controllers/campaignController.ts:6-108,180-189` (`createCampaign`, `resumeCampaign`)
- Modify: `backend/src/controllers/instagramController.ts:68-210` (`connectInstagram`)
- Test: `backend/src/controllers/__tests__/campaignGuard.test.ts`
- Test: `backend/src/controllers/__tests__/instagramGuard.test.ts`

**Interfaces:**
- Consumes: `isSessionBusy` from `../services/sessionGuard.js`.

- [ ] **Step 1: Write the failing tests**

```typescript
// backend/src/controllers/__tests__/campaignGuard.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const isSessionBusy = vi.fn();
vi.mock('../../services/sessionGuard.js', () => ({ isSessionBusy }));

const sessionFindFirst = vi.fn().mockResolvedValue({ id: 's1' });
const campaignFindMany = vi.fn().mockResolvedValue([]);
vi.mock('../../lib/prisma.js', () => ({
  default: {
    instagramSession: { findFirst: sessionFindFirst },
    campaign: { findMany: campaignFindMany, update: vi.fn() },
  },
}));
vi.mock('../../services/jobWorker.js', () => ({ enqueueJobs: vi.fn() }));

import { createCampaign, resumeCampaign } from '../campaignController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('createCampaign with an active warm-up', () => {
  it('rejects with the warm-up reason instead of creating a campaign', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await createCampaign({ body: { userId: 'u1', name: 'n', type: 'DM', links: ['a'], messages: ['m'] } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});

describe('resumeCampaign with an active warm-up', () => {
  it('rejects with the warm-up reason instead of resuming', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await resumeCampaign({ params: { id: 'c1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
```

```typescript
// backend/src/controllers/__tests__/instagramGuard.test.ts
import { describe, it, expect, vi } from 'vitest';

const isSessionBusy = vi.fn();
vi.mock('../../services/sessionGuard.js', () => ({ isSessionBusy }));

const userFindUnique = vi.fn().mockResolvedValue({ id: 'u1' });
const sessionFindFirst = vi.fn().mockResolvedValue({ id: 's1' });
vi.mock('../../lib/prisma.js', () => ({
  default: { user: { findUnique: userFindUnique }, instagramSession: { findFirst: sessionFindFirst } },
}));

import { connectInstagram } from '../instagramController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('connectInstagram with an active warm-up', () => {
  it('rejects reconnect with the warm-up reason', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await connectInstagram({ body: { userId: 'u1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && npx vitest run src/controllers/__tests__/campaignGuard.test.ts src/controllers/__tests__/instagramGuard.test.ts`
Expected: FAIL — current code has no `isSessionBusy` check, so the mocked rejection is never consulted and the calls fall through to the (also-mocked) success path instead of returning 400.

- [ ] **Step 3: Add the guard calls**

In `createCampaign` (`campaignController.ts`), after the existing "no active Instagram session" check and before `prisma.campaign.create`, add: find the active session's id (already loaded as `session` in that function), call `const busyReason = await isSessionBusy(session.id); if (busyReason) { res.status(400).json({ error: busyReason }); return; }`.

In `resumeCampaign`, before `prisma.campaign.update(... status: 'RUNNING')`, load the campaign to get its `sessionId` (`prisma.campaign.findUnique({ where: { id }, select: { sessionId: true } })`), then the same `isSessionBusy` check/early-return.

In `connectInstagram` (`instagramController.ts`), after the existing `userExists` check and before creating/launching the profile browser context, find the user's currently active `InstagramSession` (`prisma.instagramSession.findFirst({ where: { userId, isActive: true } })`); if one exists, run the same `isSessionBusy` check/early-return on its id. (If no active session exists yet — first-ever connect — skip the check, there's nothing to be busy.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && npx vitest run src/controllers/__tests__/campaignGuard.test.ts src/controllers/__tests__/instagramGuard.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/src/controllers/campaignController.ts backend/src/controllers/instagramController.ts backend/src/controllers/__tests__/campaignGuard.test.ts backend/src/controllers/__tests__/instagramGuard.test.ts
git commit -m "feat: block campaign start/resume and Instagram reconnect while warm-up is running"
```

---

### Task 8: Frontend — Warm Up tab

**Files:**
- Modify: `frontend/src/app/page.tsx`

**Interfaces:**
- Consumes: `GET /api/warmup/status/:sessionId` → `{ active: boolean; status?: string; startedAt?: string; durationMin?: number; activityLog?: { time: string; action: string; detail: string }[] }`; `POST /api/warmup/start` body `{ userId, sessionId, durationMin }`; `POST /api/warmup/stop` body `{ warmupSessionId }`.

- [ ] **Step 1: Add the nav item and tab state**

Add `'warmup'` to the `tab` union type. Add `{ key:'warmup', icon:<Sparkles size={17}/>, label:'Warm Up' }` to `navItems` between the Comment Bot and Settings entries (import `Sparkles` from `lucide-react`). Add the topbar title line `{tab === 'warmup' && 'Warm Up'}`.

- [ ] **Step 2: Add warm-up state and polling**

Add `const [warmup, setWarmup] = useState<{ active: boolean; status?: string; startedAt?: string; durationMin?: number; activityLog?: { time:string; action:string; detail:string }[] } | null>(null);` and `const [warmupDuration, setWarmupDuration] = useState(10);`. In the existing 8s polling `useEffect` (and in `fetchAll`), when `session` is set, also `axios.get(`${API}/api/warmup/status/${session.id}`)` and `setWarmup(res.data)`.

- [ ] **Step 3: Add start/stop handlers**

```typescript
const startWarmup = async () => {
  if (!user || !session) return;
  await axios.post(`${API}/api/warmup/start`, { userId: user.id, sessionId: session.id, durationMin: warmupDuration });
  // refresh status immediately
};
const stopWarmup = async () => {
  // needs the current warmupSessionId — store it from the status response
};
```
Store the active `warmupSessionId` from the status poll (add it to the response shape in Task 6 if not already present — `getWarmupStatus` should include the row's `id` as `warmupSessionId`) so `stopWarmup` can post it.

- [ ] **Step 4: Add the tab's UI**

Render, when `tab === 'warmup'`: a card with a duration input/slider bound to `warmupDuration`, a Start button (disabled when `!session`, or when a `Campaign` is active — reuse the `campaigns.some(c => c.status === 'RUNNING' || c.status === 'QUEUED')` check already computable from existing `campaigns` state, showing the hint "A DM/Comment campaign is running — stop it before warming up."), a Stop button shown only when `warmup?.active`, a countdown (`durationMin` minus elapsed time since `startedAt`), and a scrollable list of `warmup.activityLog` entries (`time` + `action` + `detail`), newest first.

- [ ] **Step 5: Manual verification**

Run `npm run dev` from the project root, open the app, connect an account, go to the Warm Up tab, start a 1-minute warm-up, confirm the countdown and activity log update, confirm it stops on its own after a minute, and confirm the DM Bot tab's "New Campaign" is blocked with an explanatory message while warm-up is active.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/app/page.tsx
git commit -m "feat: add Warm Up tab to the sidebar"
```

---

## Self-Review Notes

- **Spec coverage:** data model (Task 1), shared helper reuse (Task 2), bidirectional exclusion (Tasks 3, 7), activity log cap + randomized picker + duration validation (Tasks 4, 5), challenge-detection stop (Task 5), restart recovery (Task 4), API (Task 6), sidebar tab (Task 8) — all covered.
- **Review Focus:** all 5 items map to a task's own test, as listed above.
- **Type consistency:** `isSessionBusy(sessionId): Promise<string | null>` is defined once in Task 3 and consumed with the same signature in Tasks 5 and 7. `startWarmup`/`stopWarmup` return shapes defined in Task 5 are consumed as-is by Task 6's handlers.
