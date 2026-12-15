import { describe, it, expect, vi, beforeEach } from 'vitest';

const { createMany } = vi.hoisted(() => ({
  createMany: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../lib/prisma.js', () => ({
  default: { jobQueue: { createMany } },
}));

import { enqueueJobs } from '../jobWorker.js';

describe('enqueueJobs', () => {
  beforeEach(() => {
    createMany.mockClear();
  });

  it('for a DM campaign, gives every target the full ordered message sequence (not one random pick)', async () => {
    const messages = ['Hey, reaching out about a collab', 'Also please share your rate card'];
    await enqueueJobs('camp-1', ['alice', 'bob'], messages, 'DM');

    const jobs = createMany.mock.calls[0][0].data as Array<{ interactionId: string; message: string }>;
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(JSON.parse(job.message)).toEqual(messages);
    }
  });

  it('for a COMMENT campaign, still picks one random variant per target (unchanged legacy behavior)', async () => {
    const messages = ['Amazing post! 🔥', 'Love this! ❤️'];
    await enqueueJobs('camp-2', ['post1', 'post2'], messages, 'COMMENT');

    const jobs = createMany.mock.calls[0][0].data as Array<{ interactionId: string; message: string }>;
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(messages).toContain(job.message);
    }
  });
});
