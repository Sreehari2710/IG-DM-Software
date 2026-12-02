import { describe, it, expect, vi } from 'vitest';

const { isSessionBusy } = vi.hoisted(() => ({ isSessionBusy: vi.fn() }));
vi.mock('../../services/sessionGuard.js', () => ({ isSessionBusy }));

const { userFindUnique, sessionFindFirst } = vi.hoisted(() => ({
  userFindUnique: vi.fn().mockResolvedValue({ id: 'u1' }),
  sessionFindFirst: vi.fn().mockResolvedValue({ id: 's1' }),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: { user: { findUnique: userFindUnique }, instagramSession: { findFirst: sessionFindFirst } },
}));

import { connectInstagram } from '../instagramController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('connectInstagram with an active warm-up', () => {
  it('rejects reconnect with the warm-up reason', async () => {
    isSessionBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await connectInstagram({ body: { userId: 'u1' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Warm-up is currently running on this account.' });
  });
});
