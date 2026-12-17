import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isUserBusy } = vi.hoisted(() => ({ isUserBusy: vi.fn() }));
vi.mock('../../services/sessionGuard.js', () => ({ isUserBusy }));

const { sessionUpdateMany } = vi.hoisted(() => ({
  sessionUpdateMany: vi.fn().mockResolvedValue({ count: 1 }),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: {
    instagramSession: { updateMany: sessionUpdateMany },
  },
}));

const { rm } = vi.hoisted(() => ({ rm: vi.fn().mockResolvedValue(undefined) }));
vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn().mockReturnValue(true),
    mkdirSync: vi.fn(),
    promises: { rm, writeFile: vi.fn() },
  },
}));

import { disconnectInstagram } from '../instagramController.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('disconnectInstagram wipes the saved browser profile', () => {
  beforeEach(() => {
    isUserBusy.mockReset().mockResolvedValue(null);
    sessionUpdateMany.mockClear();
    rm.mockClear();
  });

  it('deletes the per-user profile directory so a reconnect starts from a logged-out browser', async () => {
    const res = mockRes();
    await disconnectInstagram({ body: { userId: 'u1' } } as any, res);

    expect(sessionUpdateMany).toHaveBeenCalled();
    expect(rm).toHaveBeenCalledTimes(1);
    const [calledPath, calledOptions] = rm.mock.calls[0];
    expect(calledPath).toContain('u1');
    expect(calledOptions).toMatchObject({ recursive: true, force: true });
  });

  it('does not touch the profile directory when the disconnect is rejected (busy)', async () => {
    isUserBusy.mockResolvedValue('Warm-up is currently running on this account.');
    const res = mockRes();
    await disconnectInstagram({ body: { userId: 'u1' } } as any, res);

    expect(rm).not.toHaveBeenCalled();
  });

  it('refuses to delete outside the profiles directory for a path-traversal userId', async () => {
    const res = mockRes();
    await disconnectInstagram({ body: { userId: '../../../../evil' } } as any, res);

    expect(rm).not.toHaveBeenCalled();
  });
});
