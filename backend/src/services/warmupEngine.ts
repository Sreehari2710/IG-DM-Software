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

// LIKE and FOLLOW_UNFOLLOW are not timed phases of their own: they're
// toggles for whether REELS' occasional random like/follow sub-activities
// are allowed to fire at all, since following from inside the reels feed
// (the reel's own Follow control) replaced the old stand-alone
// explore-then-follow phase.
type ActivityKind = 'REELS' | 'STORY' | 'EXPLORE' | 'PROFILE' | 'FOLLOW_UNFOLLOW' | 'LIKE';

// A warm-up session runs as a scripted sequence of phases instead of picking
// an activity at random each tick: watch some stories, then a burst of
// reels (liking and following some of them along the way), then browse
// explore. Each phase gets a share of one "cycle"; once all phases finish,
// the cycle repeats from the top for as long as the session has time left.
const ALL_ACTIVITIES: ActivityKind[] = ['STORY', 'REELS', 'EXPLORE', 'FOLLOW_UNFOLLOW', 'LIKE'];
const CYCLE_BASE_MINUTES = 8;
const PHASE_SHARES: { kind: ActivityKind; share: number }[] = [
  { kind: 'STORY', share: 0.2 },
  { kind: 'REELS', share: 0.5 },
  { kind: 'EXPLORE', share: 0.3 },
];

// Only the selected activities get a phase; the time that would have gone to
// a skipped one is redistributed proportionally among the rest, so the
// whole cycle length is always used.
function buildCyclePhases(durationMin: number, activities: ActivityKind[] = ALL_ACTIVITIES): { kind: ActivityKind; ms: number }[] {
  const filtered = PHASE_SHARES.filter((p) => activities.includes(p.kind));
  let selected = filtered;
  if (selected.length === 0) {
    // LIKE/FOLLOW_UNFOLLOW only make sense as REELS sub-activities. If the
    // caller selected only one (or both) of those toggles and no actual
    // phase, give the whole cycle to REELS - the one surface where they do
    // anything - instead of silently falling back to every phase (which
    // would run Stories/Explore the user never asked for).
    const onlyReelsToggles = activities.length > 0 && activities.every((a) => a === 'LIKE' || a === 'FOLLOW_UNFOLLOW');
    selected = onlyReelsToggles ? PHASE_SHARES.filter((p) => p.kind === 'REELS') : PHASE_SHARES;
  }
  const totalShare = selected.reduce((sum, p) => sum + p.share, 0);
  const cycleMinutes = Math.min(durationMin, CYCLE_BASE_MINUTES);
  const cycleMs = cycleMinutes * 60_000;
  return selected.map((p) => ({ kind: p.kind, ms: Math.round((p.share / totalShare) * cycleMs) }));
}

// Ids whose next shouldContinue() check should end the loop early (set by stopWarmup)
const stoppedIds = new Set<string>();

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

// When enabled, a reel is liked roughly 1 in 4 times and followed roughly 1
// in ~7 times, not on every view: both are random sub-activities of REELS,
// not guaranteed steps, so the behavior reads as human browsing rather than
// mechanically liking/following on every reel watched. Following happens
// right on the reel itself (its author has a Follow control in the same
// view), so it never leaves the reels feed to go browse explore.
const REEL_LIKE_PROBABILITY = 0.25;
const REEL_FOLLOW_PROBABILITY = 0.15;

async function runReelsActivity(
  page: import('playwright').Page,
  click = humanClick,
  random: () => number = Math.random,
  likeEnabled = true,
  followEnabled = true,
  navigate = true
): Promise<string> {
  try {
    if (navigate) {
      // Only navigate to /reels/ the first tick of this phase occurrence;
      // later ticks just scroll the same feed onward instead of reloading
      // and losing scroll position.
      await page.goto('https://www.instagram.com/reels/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await sleep(randomBetween(1000, 2000));
    }
    // Don't wait out a full reel before moving on - a quick glance then
    // scroll reads more human than watching every reel to the end.
    await humanScroll(page);

    let detail = 'scrolled through reels';

    if (likeEnabled && random() < REEL_LIKE_PROBABILITY) {
      // Exact match: an aria-label of "Unlike" means the reel is already
      // liked, and `*="Like"` would otherwise also match that button.
      const liked = await click(page, 'svg[aria-label="Like"]').catch(() => false);
      detail = liked ? 'liked a reel' : 'scrolled through reels (no like button found)';
    }

    if (followEnabled && random() < REEL_FOLLOW_PROBABILITY) {
      // Exact match: avoid matching "Following" while looking for "Follow".
      // Not scoped to a <button> tag: Instagram renders this as a div/span
      // with role="button", not a literal <button> element. Never unfollows.
      const followed = await click(page, ':text-is("Follow")').catch(() => false);
      if (followed) {
        detail = detail === 'scrolled through reels' ? 'followed the reel creator' : `${detail}; followed the reel creator`;
      }
    }

    return detail;
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runStoryActivity(
  page: import('playwright').Page,
  click = humanClick,
  navigate = true
): Promise<string> {
  try {
    if (navigate) {
      // Only open the story tray once per phase occurrence. Reopening it on
      // every tick always lands back on the same account's first story
      // instead of moving forward.
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await sleep(randomBetween(1000, 2000));
      const opened = await click(page, 'canvas, [aria-label*="Story" i]').catch(() => false);
      await sleep(randomBetween(1000, 2000));
      return opened ? 'viewed a story' : 'no story found to view';
    }
    // Already inside the story viewer: Instagram's own ArrowRight shortcut
    // advances one story at a time - through the rest of the current
    // account's stories, then on to the next account - instead of closing
    // and reopening the same account's first story again.
    await page.keyboard.press('ArrowRight').catch(() => {});
    await sleep(randomBetween(500, 1500));
    return 'viewed a story';
  } catch (err) {
    return `failed: ${String(err)}`;
  }
}

async function runExploreActivity(
  page: import('playwright').Page,
  navigate = true,
  random: () => number = Math.random
): Promise<string> {
  try {
    if (navigate) {
      // Only navigate to /explore/ the first tick of this phase occurrence;
      // later ticks keep scrolling the same loaded grid instead of
      // reloading it from scratch on every single tick.
      await page.goto('https://www.instagram.com/explore/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await sleep(randomBetween(1000, 2000));
    }
    // A real person scrolls a feed in a quick burst of a few flicks, each
    // moving the page a noticeable amount with only a brief pause between -
    // not one scroll immediately undone by scrolling back up a little
    // (what humanScroll does for a single deliberate action elsewhere),
    // which is what made this read as stuck/jittery instead of alive.
    const flicks = 2 + Math.floor(random() * 3); // 2-4 flicks per tick
    for (let i = 0; i < flicks; i++) {
      await page.mouse.wheel(0, randomBetween(300, 650));
      await sleep(randomBetween(250, 700));
    }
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

async function runActivity(
  kind: ActivityKind,
  page: import('playwright').Page,
  likeEnabled = true,
  followEnabled = true,
  navigate = true
): Promise<string> {
  switch (kind) {
    case 'REELS': return runReelsActivity(page, humanClick, Math.random, likeEnabled, followEnabled, navigate);
    case 'STORY': return runStoryActivity(page, humanClick, navigate);
    case 'EXPLORE': return runExploreActivity(page, navigate);
    case 'PROFILE': return runProfileActivity(page);
    // FOLLOW_UNFOLLOW and LIKE are toggles consumed by the REELS branch
    // above, never their own phase, so these branches are unreachable from
    // runWarmupLoop (kept only for switch exhaustiveness / direct testing).
    case 'FOLLOW_UNFOLLOW': return 'followed the reel creator';
    case 'LIKE': return 'liked a reel';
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
  durationMin: number,
  activities: ActivityKind[] = ALL_ACTIVITIES
): Promise<void> {
  let context: Awaited<ReturnType<typeof launchContext>> | null = null;
  try {
    // Start headed so the first phase's login/activity can be visually
    // confirmed, then switch to headless once that phase completes.
    context = await launchContext(session, false, PROFILES_DIR);
    let page = await establishSession(context);

    const phases = buildCyclePhases(durationMin, activities);
    const likeEnabled = activities.includes('LIKE');
    const followEnabled = activities.includes('FOLLOW_UNFOLLOW');
    const firstPhaseKind = phases[0]?.kind;
    let firstCycle = true;
    let switchedToHeadless = false;
    let endedEarly = false;

    outer: while (shouldContinue({ startedAt, durationMin }, new Date(), stoppedIds.has(warmupId))) {
      for (const phase of phases) {
        const phaseEndsAt = Date.now() + phase.ms;
        // Navigate to the phase's surface only once per phase occurrence;
        // every later tick in this phase just keeps acting on the page
        // already loaded, instead of reloading (and losing scroll
        // position) on every single tick.
        let navigatedThisPhase = false;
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

          const detail = await runActivity(phase.kind, page, likeEnabled, followEnabled, !navigatedThisPhase);
          navigatedThisPhase = true;

          const current = await prisma.warmupSession.findUnique({ where: { id: warmupId } });
          if (current) {
            const nextLog = appendActivityLog(current.activityLog, { time: new Date().toISOString(), action: phase.kind, detail });
            await prisma.warmupSession.update({ where: { id: warmupId }, data: { activityLog: nextLog } }).catch(() => {});
          }

          // Reels and Stories move on quickly (no need to watch one fully
          // before the next); Explore is a touch slower but still brisk -
          // scrolling a grid shouldn't feel stalled.
          const tickDelayMs = phase.kind === 'REELS' || phase.kind === 'STORY'
            ? randomBetween(2000, 6000)
            : randomBetween(3000, 8000);
          await sleep(tickDelayMs);
        }

        if (endedEarly) break outer;

        if (firstCycle && !switchedToHeadless && phase.kind === firstPhaseKind) {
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
  durationMin: number,
  activities: ActivityKind[] = ALL_ACTIVITIES
): Promise<{ id: string } | { error: string }> {
  if (!(durationMin > 0)) {
    return { error: 'durationMin must be a positive number.' };
  }

  const selectedActivities = activities.length > 0 ? activities : ALL_ACTIVITIES;

  const busyReason = await isSessionBusy(sessionId);
  if (busyReason) {
    return { error: busyReason };
  }

  const session = await prisma.instagramSession.findFirst({ where: { id: sessionId, userId } });
  if (!session) {
    return { error: 'Instagram session not found.' };
  }

  const warmup = await prisma.warmupSession.create({
    data: { userId, sessionId, durationMin, activities: JSON.stringify(selectedActivities) },
  });

  // Fire-and-forget: the loop runs in the background, not awaited here.
  void runWarmupLoop(warmup.id, session, warmup.startedAt, durationMin, selectedActivities);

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
  ALL_ACTIVITIES,
  appendActivityLog,
  buildCyclePhases,
  shouldContinue,
  dismissOnetapPrompt,
  runReelsActivity,
  runExploreActivity,
  runStoryActivity,
  recoverStaleWarmups,
  runWarmupLoop,
  startWarmup,
  stopWarmup,
};
export type { ActivityKind, ActivityLogEntry };
