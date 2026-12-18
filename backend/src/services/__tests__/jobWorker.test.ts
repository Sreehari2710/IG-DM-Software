import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { createMany } = vi.hoisted(() => ({
  createMany: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../lib/prisma.js', () => ({
  default: { jobQueue: { createMany } },
}));

import { enqueueJobs, computeDelayMs } from '../jobWorker.js';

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

describe('computeDelayMs — the gap the user configures should be the real gap between messages', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds no extra cooldown when the job itself already took longer than the configured max delay', () => {
    // A single DM send (navigate, search, type a long multi-message template)
    // routinely takes well over the 5-15s "delay" a user configures, which is
    // why campaigns were taking far longer than the slider implied — the old
    // code always added a fresh 5-15s on top regardless of how long the job
    // just took.
    const elapsedMs = 45_000; // this job alone took 45s
    const delay = computeDelayMs(5, 15, elapsedMs);
    expect(delay).toBe(0);
  });

  it('tops up only the remaining time when the job finished faster than the configured delay', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0); // picks the minimum of the range
    const delay = computeDelayMs(5, 15, 2_000); // job took 2s, min delay is 5s
    expect(delay).toBe(3_000); // 5s target - 2s already elapsed
  });

  it('never returns a negative delay', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const delay = computeDelayMs(5, 15, 999_999);
    expect(delay).toBeGreaterThanOrEqual(0);
  });
});
