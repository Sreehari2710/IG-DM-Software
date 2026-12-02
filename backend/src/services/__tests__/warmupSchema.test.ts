import { describe, it, expect } from 'vitest';
import prisma from '../../lib/prisma.js';

describe('WarmupSession schema', () => {
  it('round-trips a row through the Prisma client', async () => {
    await expect(prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: `wtest-${Date.now()}@x.com`, name: 'T', password: 'x' } });
      const session = await tx.instagramSession.create({ data: { userId: user.id, instagramUsername: 'wtest' } });
      const warmup = await tx.warmupSession.create({
        data: { userId: user.id, sessionId: session.id, durationMin: 10 },
      });
      expect(warmup.status).toBe('RUNNING');
      expect(warmup.activityLog).toBe('[]');
      throw new Error('rollback'); // discard all writes
    })).rejects.toThrow('rollback');
  });
});
