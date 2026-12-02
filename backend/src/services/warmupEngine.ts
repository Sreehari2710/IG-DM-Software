/**
 * Warm-up engine: runs a timed, randomized "look human" session on a
 * connected Instagram account, independent of the DM/Comment JobQueue.
 */

import prisma from '../lib/prisma.js';

type ActivityKind = 'REELS' | 'STORY' | 'EXPLORE' | 'PROFILE' | 'FOLLOW_UNFOLLOW';
const ACTIVITIES: ActivityKind[] = ['REELS', 'STORY', 'EXPLORE', 'PROFILE', 'FOLLOW_UNFOLLOW'];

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

export { appendActivityLog, pickRandomActivity, shouldContinue, recoverStaleWarmups };
export type { ActivityKind, ActivityLogEntry };
