import { describe, it, expect, vi, beforeEach } from 'vitest';

const { executeRawUnsafe } = vi.hoisted(() => ({ executeRawUnsafe: vi.fn().mockResolvedValue(0) }));
vi.mock('../../lib/prisma.js', () => ({
  default: { $executeRawUnsafe: executeRawUnsafe },
}));

import { ensureWarmupSessionTable, ensureWarmupSessionActivitiesColumn } from '../dbSchemaSync.js';

beforeEach(() => executeRawUnsafe.mockClear());

describe('ensureWarmupSessionTable', () => {
  it('issues an idempotent CREATE TABLE IF NOT EXISTS for WarmupSession', async () => {
    await ensureWarmupSessionTable();
    expect(executeRawUnsafe).toHaveBeenCalledTimes(1);
    const sql = executeRawUnsafe.mock.calls[0][0] as string;
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "WarmupSession"');
    expect(sql).toContain('"userId" TEXT NOT NULL');
    expect(sql).toContain('"sessionId" TEXT NOT NULL');
    expect(sql).toContain('REFERENCES "User"');
    expect(sql).toContain('REFERENCES "InstagramSession"');
  });

  it('does not throw when the table already exists', async () => {
    executeRawUnsafe.mockRejectedValueOnce(new Error('table already exists'));
    await expect(ensureWarmupSessionTable()).resolves.toBeUndefined();
  });

  it('does not throw when the underlying call fails for another reason', async () => {
    executeRawUnsafe.mockRejectedValueOnce(new Error('disk full'));
    await expect(ensureWarmupSessionTable()).resolves.toBeUndefined();
  });
});

describe('ensureWarmupSessionActivitiesColumn', () => {
  it('issues an ALTER TABLE to add the activities column with its default', async () => {
    executeRawUnsafe.mockResolvedValueOnce(0);
    await ensureWarmupSessionActivitiesColumn();
    expect(executeRawUnsafe).toHaveBeenCalledTimes(1);
    const sql = executeRawUnsafe.mock.calls[0][0] as string;
    expect(sql).toContain('ALTER TABLE "WarmupSession"');
    expect(sql).toContain('ADD COLUMN "activities"');
  });

  it('does not throw when the column already exists', async () => {
    executeRawUnsafe.mockRejectedValueOnce(new Error('duplicate column name: activities'));
    await expect(ensureWarmupSessionActivitiesColumn()).resolves.toBeUndefined();
  });

  it('does not throw when the underlying call fails for another reason', async () => {
    executeRawUnsafe.mockRejectedValueOnce(new Error('disk full'));
    await expect(ensureWarmupSessionActivitiesColumn()).resolves.toBeUndefined();
  });
});
