/**
 * Warm-up engine: runs a timed, randomized "look human" session on a
 * connected Instagram account, independent of the DM/Comment JobQueue.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../lib/prisma.js';
import { launchContext } from './browserContext.js';
import { detectChallenge, humanScroll, humanClick, sleep, randomBetween } from './humanActions.js';
import { isSessionBusy } from './sessionGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USER_DATA_PATH = process.env.USER_DATA_PATH || path.join(__dirname, '..', '..');
const PROFILES_DIR = path.join(USER_DATA_PATH, 'profiles');

type ActivityKind = 'REELS' | 'STORY' | 'EXPLORE' | 'PROFILE' | 'FOLLOW_UNFOLLOW';

// A warm-up session runs as a scripted sequence of phases instead of picking
// an activity at random each tick: watch some stories, then a burst of
// reels, then browse explore, then follow a few profiles found there. Each
// phase gets a share of one "cycle"; once all phases finish, the cycle
// repeats from the top for as long as the session has time left.
// TEMP DEBUG: isolate FOLLOW_UNFOLLOW only, and skip the headless switch, to
// diagnose the follow-button selector live. Set back to false to restore the
// normal full phase sequence and the headed->headless switch.
const DEBUG_FOLLOW_ONLY_HEADED = true;

const CYCLE_BASE_MINUTES = 8;
const PHASE_SHARES: { kind: ActivityKind; share: number }[] = [
  { kind: 'STORY', share: 0.15 },
  { kind: 'REELS', share: 0.40 },
  { kind: 'EXPLORE', share: 0.25 },
  { kind: 'FOLLOW_UNFOLLOW', share: 0.20 },
];

function buildCyclePhases(durationMin: number): { kind: ActivityKind; ms: number }[] {
  const cycleMinutes = Math.min(durationMin, CYCLE_BASE_MINUTES);
  const cycleMs = cycleMinutes * 60_000;
  return PHASE_SHARES.map((p) => ({ kind: p.kind, ms: Math.round(p.share * cycleMs) }));
}

// Ids whose next shouldContinue() check should end the loop early (set by stopWarmup)
const stoppedIds = new Set<string>();

// Profile URLs each warm-up session has itself followed, so unfollow only
// ever targets accounts warm-up followed, never a pre-existing follow.
const followedByWarmup = new Map<string, Set<string>>();

function decideFollowAction(followedCount: number, rng: () => number = Math.random): 'FOLLOW' | 'UNFOLLOW' {
  if (followedCount === 0) return 'FOLLOW';
  return rng() < 0.3 ? 'FOLLOW' : 'UNFOLLOW';
}

// Instagram shows a "Continue as <username>" interstitial at /accounts/onetap/
// after loading with a remembered session. Navigating straight past it (e.g.
// to /explore/ or /reels/) gets served the logged-out, public version of the
// page instead, so this must be dismissed once before any activity runs.
async function dismissOnetapPrompt(
  page: import('playwright').Page,
  click: (page: import('playwright').Page, selector: string) => Promise<boolean> = humanClick
): Promise<boolean> {
  if (!page.url().includes('/accounts/onetap/')) return false;
  return click(page, 'button:text-is("Continue")');
}

type ActivityLogEntry = { time: string; action: string; detail: string };

const ACTIVITY_LOG_LIMIT = 50;

function appendActivityLog(current: string, entry: ActivityLogEntry): string {
  let log: ActivityLogEntry[];
  try {
    log = JSON.parse(current);
  } catch {
    log = [];
  }
  log.push(entry);
  return JSON.stringify(log.slice(-ACTIVITY_LOG_LIMIT));
}

function shouldContinue(
  session: { startedAt: Date; durationMin: number },
  now: Date,
  stopped: boolean
): boolean {
  if (stopped) return false;
  const elapsedMin = (now.getTime() - session.startedAt.getTime()) / 60000;
  return elapsedMin < session.durationMin;
}

async function recoverStaleWarmups(): Promise<void> {
  const recovery = await prisma.warmupSession.updateMany({
    where: { status: 'RUNNING' },
    data: { status: 'STOPPED', endedAt: new Date() },
  });
  if (recovery.count > 0) {
    console.log(`[Warmup] Recovered ${recovery.count} stuck RUNNING warm-up(s) back to STOPPED.`);
  }
}

// ─── Activity implementations ────────────────────────────────────────────────
// Each navigates to the relevant Instagram surface and performs a small
// human-like interaction, returning a short detail string for the log.
// A failure here ends the tick, not the whole warm-up session.

async function runReelsActivity(page: import('playwright').Page): Promise<string> {
  try {
    await page.goto('https://www.instagram.com/reels/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    await humanScroll(page);
    if (Math.random() < 0.5) {
      // Exact match: an aria-label of "Unlike" means the reel is already
      // liked, and `*="Like"` would otherwise also match that button.
      const liked = await humanClick(page, 'svg[aria-label="Like"]').catch(() => false);
      return liked ? 'liked a reel' : 'scrolled through reels (no like button found)';
    }
    return 'scrolled through reels';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runStoryActivity(page: import('playwright').Page): Promise<string> {
  try {
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    const opened = await humanClick(page, 'canvas, [aria-label*="Story" i]').catch(() => false);
    await sleep(randomBetween(2000, 4000));
    return opened ? 'viewed a story' : 'no story found to view';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runExploreActivity(page: import('playwright').Page): Promise<string> {
  try {
    await page.goto('https://www.instagram.com/explore/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    await humanScroll(page);
    return 'browsed explore';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runProfileActivity(page: import('playwright').Page): Promise<string> {
  try {
    await page.goto('https://www.instagram.com/explore/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    const visited = await humanClick(page, 'main a[href^="/"][role="link"]').catch(() => false);
    await sleep(randomBetween(1500, 3000));
    await humanScroll(page);
    return visited ? 'visited a profile' : 'no profile link found to visit';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runFollowUnfollowActivity(page: import('playwright').Page, warmupId: string): Promise<string> {
  try {
    const followed = followedByWarmup.get(warmupId) ?? new Set<string>();
    const action = decideFollowAction(followed.size);

    if (action === 'UNFOLLOW') {
      const target = followed.values().next().value as string;
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await sleep(randomBetween(1000, 2000));
      // Exact match: avoid matching "Follow" while looking for "Following".
      // Not scoped to a <button> tag: Instagram renders this as a div/span
      // with role="button", not a literal <button> element.
      const openedConfirm = await humanClick(page, ':text-is("Following")').catch(() => false);
      if (!openedConfirm) return 'tried to unfollow a profile warm-up had followed, but the button was gone';
      await sleep(randomBetween(500, 1000));
      const confirmed = await humanClick(page, ':text-is("Unfollow")').catch(() => false);
      if (!confirmed) return 'opened unfollow confirmation but could not confirm it';
      followed.delete(target);
      followedByWarmup.set(warmupId, followed);
      return 'unfollowed a profile warm-up had followed';
    }

    await page.goto('https://www.instagram.com/explore/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    const visited = await humanClick(page, 'main a[href^="/"][role="link"]').catch(() => false);
    if (!visited) return 'no profile link found to follow';
    await sleep(randomBetween(1500, 2500));
    // Exact match: avoid matching "Following" while looking for "Follow".
    // Not scoped to a <button> tag — see the unfollow case above.
    const followedNow = await humanClick(page, ':text-is("Follow")').catch(() => false);
    if (!followedNow) return 'visited a profile but did not follow (already following, or no Follow button)';
    followed.add(page.url());
    followedByWarmup.set(warmupId, followed);
    return 'followed a profile';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runActivity(kind: ActivityKind, page: import('playwright').Page, warmupId: string): Promise<string> {
  switch (kind) {
    case 'REELS': return runReelsActivity(page);
    case 'STORY': return runStoryActivity(page);
    case 'EXPLORE': return runExploreActivity(page);
    case 'PROFILE': return runProfileActivity(page);
    case 'FOLLOW_UNFOLLOW': return runFollowUnfollowActivity(page, warmupId);
  }
}

// ─── Orchestration ──────────────────────────────────────────────────────────

async function establishSession(context: Awaited<ReturnType<typeof launchContext>>) {
  const page = await context.newPage();
  await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  await sleep(randomBetween(1000, 2000));
  await dismissOnetapPrompt(page);
  await sleep(randomBetween(1000, 2000));
  return page;
}

// Closes the headed context used to visually confirm login, then relaunches
// the same on-disk profile headless — the now-confirmed session cookies
// carry over, so the account stays logged in without the visible window.
async function switchToHeadless(
  oldContext: Awaited<ReturnType<typeof launchContext>>,
  session: { browserProfilePath: string | null; storageStatePath: string | null; proxyUrl: string | null }
): Promise<Awaited<ReturnType<typeof launchContext>>> {
  await Promise.race([
    oldContext.close(),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]).catch(() => {});
  return launchContext(session, true, PROFILES_DIR);
}

async function runWarmupLoop(
  warmupId: string,
  session: { browserProfilePath: string | null; storageStatePath: string | null; proxyUrl: string | null },
  startedAt: Date,
  durationMin: number
): Promise<void> {
  let context: Awaited<ReturnType<typeof launchContext>> | null = null;
  try {
    // Start headed so the first phase's login/activity can be visually
    // confirmed, then switch to headless once that phase completes.
    context = await launchContext(session, false, PROFILES_DIR);
    let page = await establishSession(context);

    const phases = DEBUG_FOLLOW_ONLY_HEADED
      ? [{ kind: 'FOLLOW_UNFOLLOW' as ActivityKind, ms: durationMin * 60_000 }]
      : buildCyclePhases(durationMin);
    let firstCycle = true;
    let switchedToHeadless = false;
    let endedEarly = false;

    outer: while (shouldContinue({ startedAt, durationMin }, new Date(), stoppedIds.has(warmupId))) {
      for (const phase of phases) {
        const phaseEndsAt = Date.now() + phase.ms;
        while (Date.now() < phaseEndsAt && shouldContinue({ startedAt, durationMin }, new Date(), stoppedIds.has(warmupId))) {
          const challenged = await detectChallenge(page);
          if (challenged) {
            await prisma.warmupSession.update({
              where: { id: warmupId },
              data: { status: 'FAILED', endedAt: new Date() },
            }).catch(() => {});
            endedEarly = true;
            break;
          }

          const detail = await runActivity(phase.kind, page, warmupId);

          const current = await prisma.warmupSession.findUnique({ where: { id: warmupId } });
          if (current) {
            const nextLog = appendActivityLog(current.activityLog, { time: new Date().toISOString(), action: phase.kind, detail });
            await prisma.warmupSession.update({ where: { id: warmupId }, data: { activityLog: nextLog } }).catch(() => {});
          }

          await sleep(randomBetween(5000, 20000));
        }

        if (endedEarly) break outer;

        if (!DEBUG_FOLLOW_ONLY_HEADED && firstCycle && !switchedToHeadless && phase.kind === 'STORY') {
          context = await switchToHeadless(context, session);
          page = await establishSession(context);
          switchedToHeadless = true;
        }
      }
      firstCycle = false;
    }

    // Loop exited naturally (duration elapsed) or via stop signal — only
    // overwrite status if a challenge-triggered FAILED update didn't already run.
    const finalRow = await prisma.warmupSession.findUnique({ where: { id: warmupId } });
    if (finalRow && finalRow.status === 'RUNNING') {
      const finishedStatus = stoppedIds.has(warmupId) ? 'STOPPED' : 'COMPLETED';
      await prisma.warmupSession.update({
        where: { id: warmupId },
        data: { status: finishedStatus, endedAt: new Date() },
      }).catch(() => {});
    }
  } catch (err) {
    console.error(`[Warmup] Loop for ${warmupId} threw an exception:`, err);
    await prisma.warmupSession.update({
      where: { id: warmupId },
      data: { status: 'FAILED', endedAt: new Date() },
    }).catch(() => {});
  } finally {
    stoppedIds.delete(warmupId);
    followedByWarmup.delete(warmupId);
    if (context) {
      await Promise.race([
        context.close(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]).catch(() => {});
    }
  }
}

async function startWarmup(
  userId: string,
  sessionId: string,
  durationMin: number
): Promise<{ id: string } | { error: string }> {
  if (!(durationMin > 0)) {
    return { error: 'durationMin must be a positive number.' };
  }

  const busyReason = await isSessionBusy(sessionId);
  if (busyReason) {
    return { error: busyReason };
  }

  const session = await prisma.instagramSession.findFirst({ where: { id: sessionId, userId } });
  if (!session) {
    return { error: 'Instagram session not found.' };
  }

  const warmup = await prisma.warmupSession.create({
    data: { userId, sessionId, durationMin },
  });

  // Fire-and-forget: the loop runs in the background, not awaited here.
  void runWarmupLoop(warmup.id, session, warmup.startedAt, durationMin);

  return { id: warmup.id };
}

async function stopWarmup(warmupSessionId: string): Promise<{ success: true } | { error: string }> {
  const warmup = await prisma.warmupSession.findUnique({ where: { id: warmupSessionId } });
  if (!warmup) {
    return { error: 'Warm-up session not found.' };
  }
  if (warmup.status !== 'RUNNING') {
    return { error: 'Warm-up session is not running.' };
  }
  stoppedIds.add(warmupSessionId);
  return { success: true };
}

export {
  appendActivityLog,
  buildCyclePhases,
  shouldContinue,
  decideFollowAction,
  dismissOnetapPrompt,
  recoverStaleWarmups,
  runWarmupLoop,
  startWarmup,
  stopWarmup,
};
export type { ActivityKind, ActivityLogEntry };
