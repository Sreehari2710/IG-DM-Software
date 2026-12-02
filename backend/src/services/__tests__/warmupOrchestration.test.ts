import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isSessionBusy } = vi.hoisted(() => ({ isSessionBusy: vi.fn() }));
vi.mock('../sessionGuard.js', () => ({ isSessionBusy }));

const { warmupCreate, warmupUpdate, warmupFindUnique, sessionFindFirst } = vi.hoisted(() => ({
  warmupCreate: vi.fn(),
  warmupUpdate: vi.fn().mockResolvedValue({}),
  warmupFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: {
    warmupSession: { create: warmupCreate, update: warmupUpdate, updateMany: vi.fn(), findUnique: warmupFindUnique },
    instagramSession: { findFirst: sessionFindFirst },
  },
}));

const { detectChallenge } = vi.hoisted(() => ({ detectChallenge: vi.fn().mockResolvedValue(false) }));
vi.mock('../humanActions.js', () => ({
  detectChallenge, humanScroll: vi.fn(), humanClick: vi.fn(), sleep: vi.fn().mockResolvedValue(undefined), randomBetween: () => 1,
}));

const { newPage, close } = vi.hoisted(() => ({
  newPage: vi.fn().mockResolvedValue({ goto: vi.fn(), url: () => 'https://www.instagram.com/reels/' }),
  close: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../browserContext.js', () => ({
  launchContext: vi.fn().mockResolvedValue({ newPage, close }),
}));

import { startWarmup, stopWarmup } from '../warmupEngine.js';

describe('startWarmup', () => {
  beforeEach(() => { isSessionBusy.mockReset(); warmupCreate.mockReset(); sessionFindFirst.mockReset(); });

  it('refuses to start when isSessionBusy returns a reason', async () => {
    isSessionBusy.mockResolvedValue('A DM/Comment campaign is currently running on this account.');
    const result = await startWarmup('u1', 's1', 10);
    expect(result).toEqual({ error: 'A DM/Comment campaign is currently running on this account.' });
    expect(warmupCreate).not.toHaveBeenCalled();
  });

  it('refuses a non-positive duration before touching the session guard', async () => {
    const result = await startWarmup('u1', 's1', 0);
    expect(result).toEqual({ error: 'durationMin must be a positive number.' });
    expect(isSessionBusy).not.toHaveBeenCalled();
  });

  it('looks up the Instagram session scoped to the requesting user, not by id alone', async () => {
    isSessionBusy.mockResolvedValue(null);
    sessionFindFirst.mockResolvedValue(null); // session doesn't belong to u1 (or doesn't exist)
    const result = await startWarmup('u1', 's1', 10);
    expect(sessionFindFirst).toHaveBeenCalledWith({ where: { id: 's1', userId: 'u1' } });
    expect(result).toEqual({ error: 'Instagram session not found.' });
    expect(warmupCreate).not.toHaveBeenCalled();
  });
});

describe('stopWarmup', () => {
  it('returns an error when the warm-up session does not exist', async () => {
    warmupFindUnique.mockResolvedValue(null);
    const result = await stopWarmup('missing-id');
    expect(result).toEqual({ error: 'Warm-up session not found.' });
  });
});
