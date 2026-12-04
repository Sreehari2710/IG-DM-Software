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

  it('returns 400, not 409, when the engine reports the session was not found', async () => {
    startWarmup.mockResolvedValue({ error: 'Instagram session not found.' });
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1', sessionId: 's1', durationMin: 10 } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 without calling the engine when durationMin is not a positive whole number', async () => {
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1', sessionId: 's1', durationMin: 1.5 } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(startWarmup).not.toHaveBeenCalled();
  });

  it('returns 400 without calling the engine when durationMin exceeds the allowed range', async () => {
    const res = mockRes();
    await startWarmupHandler({ body: { userId: 'u1', sessionId: 's1', durationMin: 500 } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(startWarmup).not.toHaveBeenCalled();
  });
});

describe('stopWarmupHandler', () => {
  beforeEach(() => stopWarmup.mockReset());

  it('returns 404 when the engine reports the session was not found', async () => {
    stopWarmup.mockResolvedValue({ error: 'Warm-up session not found.' });
    const res = mockRes();
    await stopWarmupHandler({ body: { warmupSessionId: 'missing' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 400 without calling the engine when warmupSessionId is missing', async () => {
    const res = mockRes();
    await stopWarmupHandler({ body: {} } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(stopWarmup).not.toHaveBeenCalled();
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
