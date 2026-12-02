import { describe, it, expect, vi, beforeEach } from 'vitest';

const { campaignFindFirst, warmupFindFirst } = vi.hoisted(() => ({
  campaignFindFirst: vi.fn(),
  warmupFindFirst: vi.fn(),
}));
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
