import { describe, it, expect, vi, beforeEach } from 'vitest';

const { startWarmup, stopWarmup } = vi.hoisted(() => ({
  startWarmup: vi.fn(),
  stopWarmup: vi.fn(),
}));
vi.mock('../../services/warmupEngine.js', () => ({ startWarmup, stopWarmup }));

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ default: { warmupSession: { findFirst } } }));

import { startWarmupHandler, stopWarmupHandler, getWarmupStatus } from '../warmupController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('startWarmupHandler', () => {
  beforeEach(() => startWarmup.mockReset());

  it('returns 400 when a required field is missing', async () => {
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 409 with the reason when the engine reports a conflict', async () => {
    startWarmup.mockResolvedValue({ error: 'Warm-up is currently running on this account.' });
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1', sessionId: 's1', durationMin: 10 } } as any, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});

describe('stopWarmupHandler', () => {
  it('returns 404 when the engine reports the session was not found', async () => {
    stopWarmup.mockResolvedValue({ error: 'Warm-up session not found.' });
    const res = mockRes();
    await stopWarmupHandler({ body: { warmupSessionId: 'missing' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('getWarmupStatus', () => {
  it('returns connected: false shaped response when no session exists', async () => {
    findFirst.mockResolvedValue(null);
    const res = mockRes();
    await getWarmupStatus({ params: { sessionId: 's1' } } as any, res);
    expect(res.json).toHaveBeenCalledWith({ active: false });
  });
});
