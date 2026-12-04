import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isWarmupRunningOnSession } = vi.hoisted(() => ({ isWarmupRunningOnSession: vi.fn() }));
vi.mock('../../services/sessionGuard.js', () => ({ isWarmupRunningOnSession }));

const { sessionFindFirst, campaignFindMany, campaignFindUnique, campaignUpdate } = vi.hoisted(() => ({
  sessionFindFirst: vi.fn().mockResolvedValue({ id: 's1' }),
  campaignFindMany: vi.fn().mockResolvedValue([]),
  campaignFindUnique: vi.fn().mockResolvedValue({ sessionId: 's1' }),
  campaignUpdate: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: {
    instagramSession: { findFirst: sessionFindFirst },
    campaign: { findMany: campaignFindMany, findUnique: campaignFindUnique, update: campaignUpdate },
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
  beforeEach(() => isWarmupRunningOnSession.mockReset());

  it('rejects with the warm-up reason instead of creating a campaign', async () => {
    isWarmupRunningOnSession.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await createCampaign({ body: { userId: 'u1', name: 'n', type: 'DM', links: ['a'], messages: ['m'] } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });

  it('does not reject just because another campaign is already active (not a warm-up)', async () => {
    isWarmupRunningOnSession.mockResolvedValue(null);
    const res = mockRes();
    await createCampaign({ body: { userId: 'u1', name: 'n2', type: 'DM', links: ['a'], messages: ['m'] } } as any, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
  });
});

describe('resumeCampaign with an active warm-up', () => {
  beforeEach(() => isWarmupRunningOnSession.mockReset());

  it('rejects with the warm-up reason instead of resuming', async () => {
    isWarmupRunningOnSession.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await resumeCampaign({ params: { id: 'c1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('allows resuming while another campaign is active (not a warm-up)', async () => {
    isWarmupRunningOnSession.mockResolvedValue(null);
    const res = mockRes();
    await resumeCampaign({ params: { id: 'c1' } } as any, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
  });
});
