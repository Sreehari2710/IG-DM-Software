/**
 * Mutual-exclusion guard: an Instagram session's persistent browser
 * profile can only be driven by one Playwright context at a time, so a
 * DM/Comment campaign and a warm-up session can never run concurrently
 * on the same InstagramSession.
 */

import prisma from '../lib/prisma.js';

// Checked by user id, not session id: a disconnect/reconnect creates a new
// InstagramSession row but reuses the same on-disk browser profile
// directory (keyed by userId), so the lock must follow the user, not the
// currently-active session row.
async function isUserBusy(userId: string): Promise<string | null> {
  const activeCampaign = await prisma.campaign.findFirst({
    where: { userId, status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (activeCampaign) {
    return 'A DM/Comment campaign is currently running on this account.';
  }

  const activeJob = await prisma.jobQueue.findFirst({
    where: { status: 'RUNNING', campaign: { userId } },
  });
  if (activeJob) {
    return 'A DM/Comment job is still finishing on this account.';
  }

  const activeWarmup = await prisma.warmupSession.findFirst({
    where: { userId, status: 'RUNNING' },
  });
  if (activeWarmup) {
    return 'Warm-up is currently running on this account.';
  }

  return null;
}

async function isWarmupRunningOnSession(sessionId: string): Promise<string | null> {
  const activeWarmup = await prisma.warmupSession.findFirst({
    where: { sessionId, status: 'RUNNING' },
  });
  if (activeWarmup) {
    return 'Warm-up is currently running on this account.';
  }
  return null;
}

async function isSessionBusy(sessionId: string): Promise<string | null> {
  const activeCampaign = await prisma.campaign.findFirst({
    where: { sessionId, status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (activeCampaign) {
    return 'A DM/Comment campaign is currently running on this account.';
  }

  const activeJob = await prisma.jobQueue.findFirst({
    where: { status: 'RUNNING', campaign: { sessionId } },
  });
  if (activeJob) {
    return 'A DM/Comment job is still finishing on this account.';
  }

  return isWarmupRunningOnSession(sessionId);
}

export { isSessionBusy, isWarmupRunningOnSession, isUserBusy };
