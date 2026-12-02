import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isSessionBusy } = vi.hoisted(() => ({ isSessionBusy: vi.fn() }));
vi.mock('../../services/sessionGuard.js', () => ({ isSessionBusy }));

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
  beforeEach(() => isSessionBusy.mockReset());

  it('rejects with the warm-up reason instead of creating a campaign', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await createCampaign({ body: { userId: 'u1', name: 'n', type: 'DM', links: ['a'], messages: ['m'] } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});

describe('resumeCampaign with an active warm-up', () => {
  beforeEach(() => isSessionBusy.mockReset());

  it('rejects with the warm-up reason instead of resuming', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await resumeCampaign({ params: { id: 'c1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
