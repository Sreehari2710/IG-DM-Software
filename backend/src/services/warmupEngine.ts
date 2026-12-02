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
const ACTIVITIES: ActivityKind[] = ['REELS', 'STORY', 'EXPLORE', 'PROFILE', 'FOLLOW_UNFOLLOW'];

// Ids whose next shouldContinue() check should end the loop early (set by stopWarmup)
const stoppedIds = new Set<string>();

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

function pickRandomActivity(rng: () => number = Math.random): ActivityKind {
  return ACTIVITIES[Math.floor(rng() * ACTIVITIES.length)];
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
      await humanClick(page, 'svg[aria-label*="Like" i]').catch(() => {});
      return 'liked a reel';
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
    await humanClick(page, 'canvas, [aria-label*="Story" i]').catch(() => {});
    await sleep(randomBetween(2000, 4000));
    return 'viewed a story';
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
    await humanClick(page, 'a[href^="/"][role="link"]').catch(() => {});
    await sleep(randomBetween(1500, 3000));
    await humanScroll(page);
    return 'visited a profile';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runFollowUnfollowActivity(page: import('playwright').Page): Promise<string> {
  try {
    await page.goto('https://www.instagram.com/explore/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(1000, 2000));
    await humanClick(page, 'a[href^="/"][role="link"]').catch(() => {});
    await sleep(randomBetween(1500, 2500));
    if (Math.random() < 0.3) {
      await humanClick(page, 'button:has-text("Follow")').catch(() => {});
      return 'followed a profile';
    }
    await humanClick(page, 'button:has-text("Following")').catch(() => {});
    return 'unfollowed a profile';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runActivity(kind: ActivityKind, page: import('playwright').Page): Promise<string> {
  switch (kind) {
    case 'REELS': return runReelsActivity(page);
    case 'STORY': return runStoryActivity(page);
    case 'EXPLORE': return runExploreActivity(page);
    case 'PROFILE': return runProfileActivity(page);
    case 'FOLLOW_UNFOLLOW': return runFollowUnfollowActivity(page);
  }
}

// ─── Orchestration ──────────────────────────────────────────────────────────

async function runWarmupLoop(
  warmupId: string,
  session: { browserProfilePath: string | null; storageStatePath: string | null; proxyUrl: string | null },
  startedAt: Date,
  durationMin: number
): Promise<void> {
  let context: Awaited<ReturnType<typeof launchContext>> | null = null;
  try {
    context = await launchContext(session, true, PROFILES_DIR);
    const page = await context.newPage();

    while (shouldContinue({ startedAt, durationMin }, new Date(), stoppedIds.has(warmupId))) {
      const challenged = await detectChallenge(page);
      if (challenged) {
        await prisma.warmupSession.update({
          where: { id: warmupId },
          data: { status: 'FAILED', endedAt: new Date() },
        }).catch(() => {});
        break;
      }

      const kind = pickRandomActivity();
      const detail = await runActivity(kind, page);

      const current = await prisma.warmupSession.findUnique({ where: { id: warmupId } });
      if (current) {
        const nextLog = appendActivityLog(current.activityLog, { time: new Date().toISOString(), action: kind, detail });
        await prisma.warmupSession.update({ where: { id: warmupId }, data: { activityLog: nextLog } }).catch(() => {});
      }

      await sleep(randomBetween(5000, 20000));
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
  stoppedIds.add(warmupSessionId);
  return { success: true };
}

export {
  appendActivityLog,
  pickRandomActivity,
  shouldContinue,
  recoverStaleWarmups,
  startWarmup,
  stopWarmup,
};
export type { ActivityKind, ActivityLogEntry };
