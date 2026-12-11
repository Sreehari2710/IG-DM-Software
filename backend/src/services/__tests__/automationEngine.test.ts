import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findUnique, updateCampaign, updateJobQueue, updateSession, launchContext, detectChallenge } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateCampaign: vi.fn().mockResolvedValue({}),
  updateJobQueue: vi.fn().mockResolvedValue({}),
  updateSession: vi.fn().mockResolvedValue({}),
  launchContext: vi.fn(),
  detectChallenge: vi.fn(),
}));

vi.mock('../../lib/prisma.js', () => ({
  default: {
    jobQueue: { findUnique, update: updateJobQueue },
    campaign: { update: updateCampaign },
    instagramSession: { update: updateSession },
  },
}));

vi.mock('../browserContext.js', () => ({ launchContext }));

vi.mock('../humanActions.js', () => ({
  sleep: vi.fn().mockResolvedValue(undefined),
  randomBetween: vi.fn().mockReturnValue(100),
  humanType: vi.fn().mockResolvedValue(undefined),
  humanScroll: vi.fn().mockResolvedValue(undefined),
  humanClick: vi.fn().mockResolvedValue(true),
  detectChallenge,
}));

import { runInteraction } from '../automationEngine.js';

function fakePage() {
  return {
    goto: vi.fn().mockResolvedValue(undefined),
    $: vi.fn().mockResolvedValue(null),
    locator: vi.fn().mockReturnValue({ count: vi.fn().mockResolvedValue(0) }),
    keyboard: { type: vi.fn().mockResolvedValue(undefined), press: vi.fn().mockResolvedValue(undefined) },
  };
}

function fakeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    interactionId: 'monica.sharma37',
    message: 'hey',
    campaign: {
      id: 'camp-1',
      type: 'DM',
      session: { id: 'sess-1', browserProfilePath: null, storageStatePath: null, proxyUrl: null },
    },
    ...overrides,
  };
}

describe('runInteraction — expired session handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deactivates the Instagram session and writes a clear error when a login wall is detected', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(true);
    const page = fakePage();
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(updateSession).toHaveBeenCalledWith({
      where: { id: 'sess-1' },
      data: { isActive: false },
    });

    const jobUpdateArg = updateJobQueue.mock.calls[0][0];
    expect(jobUpdateArg.data.status).toBe('FAILED');
    expect(jobUpdateArg.data.errorMsg).toMatch(/reconnect/i);

    expect(updateCampaign).toHaveBeenCalledWith({ where: { id: 'camp-1' }, data: { status: 'PAUSED' } });
  });

  it('does not touch the session when the job fails for an unrelated reason', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(false);
    const page = fakePage();
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(updateSession).not.toHaveBeenCalled();
  });
});
