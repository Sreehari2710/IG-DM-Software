/**
 * Mutual-exclusion guard: an Instagram session's persistent browser
 * profile can only be driven by one Playwright context at a time, so a
 * DM/Comment campaign and a warm-up session can never run concurrently
 * on the same InstagramSession.
 */

import prisma from '../lib/prisma.js';

async function isSessionBusy(sessionId: string): Promise<string | null> {
  const activeCampaign = await prisma.campaign.findFirst({
    where: { sessionId, status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (activeCampaign) {
    return 'A DM/Comment campaign is currently running on this account.';
  }

  const activeWarmup = await prisma.warmupSession.findFirst({
    where: { sessionId, status: 'RUNNING' },
  });
  if (activeWarmup) {
    return 'Warm-up is currently running on this account.';
  }

  return null;
}

export { isSessionBusy };
