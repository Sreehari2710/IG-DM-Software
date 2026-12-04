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

const { newPage, close, launchContext } = vi.hoisted(() => ({
  newPage: vi.fn().mockResolvedValue({ goto: vi.fn().mockResolvedValue(undefined), url: () => 'https://www.instagram.com/reels/' }),
  close: vi.fn().mockResolvedValue(undefined),
  launchContext: vi.fn(),
}));
vi.mock('../browserContext.js', () => ({ launchContext }));

import { startWarmup, stopWarmup, runWarmupLoop } from '../warmupEngine.js';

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

  it('returns an error when the warm-up session has already ended', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'w1', status: 'COMPLETED' });
    const result = await stopWarmup('w1');
    expect(result).toEqual({ error: 'Warm-up session is not running.' });
  });

  it('succeeds when the warm-up session is RUNNING', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'w1', status: 'RUNNING' });
    const result = await stopWarmup('w1');
    expect(result).toEqual({ success: true });
  });
});

describe('runWarmupLoop', () => {
  const session = { browserProfilePath: null, storageStatePath: null, proxyUrl: null };

  beforeEach(() => {
    warmupUpdate.mockClear();
    warmupFindUnique.mockReset();
    detectChallenge.mockReset().mockResolvedValue(false);
    launchContext.mockReset().mockResolvedValue({ newPage, close });
    close.mockClear();
  });

  it('ends as COMPLETED when the duration elapses with no challenge and no stop', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'loop-completed', status: 'RUNNING', activityLog: '[]' });
    // durationMin is effectively zero, so shouldContinue is already false on the first check.
    await runWarmupLoop('loop-completed', session, new Date(), 0.0000001);
    expect(warmupUpdate).toHaveBeenCalledWith({
      where: { id: 'loop-completed' },
      data: expect.objectContaining({ status: 'COMPLETED' }),
    });
  });

  it('launches headed first, then switches the same profile to headless after the first STORY phase', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'loop-headless-switch', status: 'RUNNING', activityLog: '[]' });
    await runWarmupLoop('loop-headless-switch', session, new Date(), 0.0000001);
    expect(launchContext.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(launchContext.mock.calls[0]).toEqual([session, false, expect.any(String)]);
    expect(launchContext.mock.calls[1]).toEqual([session, true, expect.any(String)]);
    expect(close).toHaveBeenCalled(); // the headed context gets closed before relaunching headless
  });

  it('ends as FAILED as soon as a challenge/login-wall is detected', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'loop-challenge', status: 'RUNNING', activityLog: '[]' });
    detectChallenge.mockResolvedValue(true);
    await runWarmupLoop('loop-challenge', session, new Date(), 10);
    expect(warmupUpdate).toHaveBeenCalledWith({
      where: { id: 'loop-challenge' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('ends as FAILED when the browser context fails to launch', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'loop-launchfail', status: 'RUNNING', activityLog: '[]' });
    launchContext.mockRejectedValue(new Error('could not launch chromium'));
    await runWarmupLoop('loop-launchfail', session, new Date(), 10);
    expect(warmupUpdate).toHaveBeenCalledWith({
      where: { id: 'loop-launchfail' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('ends as STOPPED when stopWarmup was called for this id before the loop started', async () => {
    warmupFindUnique.mockResolvedValue({ id: 'loop-stopped', status: 'RUNNING', activityLog: '[]' });
    await stopWarmup('loop-stopped'); // marks it stopped via the module-level stoppedIds set
    await runWarmupLoop('loop-stopped', session, new Date(), 10);
    expect(warmupUpdate).toHaveBeenCalledWith({
      where: { id: 'loop-stopped' },
      data: expect.objectContaining({ status: 'STOPPED' }),
    });
  });
});
