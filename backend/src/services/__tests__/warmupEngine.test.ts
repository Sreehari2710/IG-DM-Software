import { describe, it, expect, vi, beforeEach } from 'vitest';

const { updateMany } = vi.hoisted(() => ({
  updateMany: vi.fn().mockResolvedValue({ count: 0 }),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: { warmupSession: { updateMany } },
}));

import { appendActivityLog, pickRandomActivity, shouldContinue, recoverStaleWarmups, decideFollowAction, dismissOnetapPrompt } from '../warmupEngine.js';

describe('appendActivityLog', () => {
  it('adds the new entry and keeps only the most recent 50', () => {
    const existing = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ time: String(i), action: 'REELS', detail: 'x' })));
    const result = JSON.parse(appendActivityLog(existing, { time: '50', action: 'STORY', detail: 'y' }));
    expect(result.length).toBe(50);
    expect(result[result.length - 1]).toEqual({ time: '50', action: 'STORY', detail: 'y' });
    expect(result[0].time).toBe('1'); // oldest (time "0") was dropped
  });
});

describe('pickRandomActivity', () => {
  it('only ever returns one of the five known actions', () => {
    const valid = ['REELS', 'STORY', 'EXPLORE', 'PROFILE', 'FOLLOW_UNFOLLOW'];
    for (let i = 0; i < 100; i++) {
      expect(valid).toContain(pickRandomActivity());
    }
  });
});

describe('shouldContinue', () => {
  it('returns false once elapsed time reaches durationMin', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:10:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, false)).toBe(false);
  });

  it('returns true while still within durationMin and not stopped', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:05:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, false)).toBe(true);
  });

  it('returns false when stopped is true even if time remains', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:01:00Z');
    expect(shouldContinue({ startedAt, durationMin: 10 }, now, true)).toBe(false);
  });
});

describe('decideFollowAction', () => {
  it('always follows when nothing has been followed yet (never unfollows a pre-existing account)', () => {
    for (let i = 0; i < 50; i++) {
      expect(decideFollowAction(0, Math.random)).toBe('FOLLOW');
    }
  });

  it('only unfollows accounts warm-up itself followed, so it can unfollow once something is tracked', () => {
    expect(decideFollowAction(2, () => 0.9)).toBe('UNFOLLOW');
  });

  it('can still choose to follow another account even when some are already tracked', () => {
    expect(decideFollowAction(2, () => 0.0)).toBe('FOLLOW');
  });
});

describe('dismissOnetapPrompt', () => {
  it('clicks Continue when Instagram shows the remembered-login interstitial', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const page = { url: () => 'https://www.instagram.com/accounts/onetap/?next=%2F' } as any;
    const clicked = await dismissOnetapPrompt(page, click);
    expect(click).toHaveBeenCalledWith(page, 'button:text-is("Continue")');
    expect(clicked).toBe(true);
  });

  it('does nothing when not on the onetap interstitial', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const page = { url: () => 'https://www.instagram.com/explore/' } as any;
    const clicked = await dismissOnetapPrompt(page, click);
    expect(click).not.toHaveBeenCalled();
    expect(clicked).toBe(false);
  });
});

describe('recoverStaleWarmups', () => {
  beforeEach(() => updateMany.mockClear());

  it('marks all RUNNING warm-ups as STOPPED with an endedAt', async () => {
    await recoverStaleWarmups();
    expect(updateMany).toHaveBeenCalledWith({
      where: { status: 'RUNNING' },
      data: expect.objectContaining({ status: 'STOPPED', endedAt: expect.any(Date) }),
    });
  });
});
