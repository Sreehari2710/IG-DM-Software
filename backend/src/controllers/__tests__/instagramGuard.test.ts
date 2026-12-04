import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isUserBusy } = vi.hoisted(() => ({ isUserBusy: vi.fn() }));
vi.mock('../../services/sessionGuard.js', () => ({ isUserBusy }));

const { userFindUnique, sessionFindFirst, sessionUpdateMany } = vi.hoisted(() => ({
  userFindUnique: vi.fn().mockResolvedValue({ id: 'u1' }),
  sessionFindFirst: vi.fn().mockResolvedValue({ id: 's1' }),
  sessionUpdateMany: vi.fn().mockResolvedValue({ count: 0 }),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: {
    user: { findUnique: userFindUnique },
    instagramSession: { findFirst: sessionFindFirst, updateMany: sessionUpdateMany },
  },
}));

import { connectInstagram, disconnectInstagram } from '../instagramController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('connectInstagram with an active warm-up', () => {
  beforeEach(() => isUserBusy.mockReset());

  it('rejects reconnect with the warm-up reason, checked by user id (not just the active session)', async () => {
    isUserBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await connectInstagram({ body: { userId: 'u1' } } as any, res);
    expect(isUserBusy).toHaveBeenCalledWith('u1');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});

describe('disconnectInstagram with an active warm-up', () => {
  beforeEach(() => { isUserBusy.mockReset(); sessionUpdateMany.mockClear(); });

  it('rejects the disconnect instead of leaving the warm-up running with no visible session', async () => {
    isUserBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await disconnectInstagram({ body: { userId: 'u1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(sessionUpdateMany).not.toHaveBeenCalled();
  });

  it('allows disconnect when nothing is running', async () => {
    isUserBusy.mockResolvedValue(null);
    const res = mockRes();
    await disconnectInstagram({ body: { userId: 'u1' } } as any, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(sessionUpdateMany).toHaveBeenCalled();
  });
});
