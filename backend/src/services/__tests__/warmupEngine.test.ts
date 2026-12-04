import { describe, it, expect, vi, beforeEach } from 'vitest';

const { updateMany } = vi.hoisted(() => ({
  updateMany: vi.fn().mockResolvedValue({ count: 0 }),
}));
vi.mock('../../lib/prisma.js', () => ({
  default: { warmupSession: { updateMany } },
}));

vi.mock('../humanActions.js', () => ({
  sleep: vi.fn().mockResolvedValue(undefined),
  randomBetween: () => 1,
  humanScroll: vi.fn().mockResolvedValue(undefined),
  humanClick: vi.fn().mockResolvedValue(false),
  detectChallenge: vi.fn().mockResolvedValue(false),
}));

import { appendActivityLog, buildCyclePhases, shouldContinue, recoverStaleWarmups, dismissOnetapPrompt, runReelsActivity } from '../warmupEngine.js';

describe('appendActivityLog', () => {
  it('adds the new entry and keeps only the most recent 50', () => {
    const existing = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ time: String(i), action: 'REELS', detail: 'x' })));
    const result = JSON.parse(appendActivityLog(existing, { time: '50', action: 'STORY', detail: 'y' }));
    expect(result.length).toBe(50);
    expect(result[result.length - 1]).toEqual({ time: '50', action: 'STORY', detail: 'y' });
    expect(result[0].time).toBe('1'); // oldest (time "0") was dropped
  });
});

describe('buildCyclePhases', () => {
  it('splits a cycle into STORY, REELS, EXPLORE, FOLLOW_UNFOLLOW in that order', () => {
    const phases = buildCyclePhases(8);
    expect(phases.map(p => p.kind)).toEqual(['STORY', 'REELS', 'EXPLORE', 'FOLLOW_UNFOLLOW']);
  });

  it('gives each phase a share of the cycle length, totalling the full cycle', () => {
    const phases = buildCyclePhases(8);
    const totalMs = phases.reduce((sum, p) => sum + p.ms, 0);
    expect(totalMs).toBe(8 * 60_000);
    expect(phases.find(p => p.kind === 'REELS')!.ms).toBeGreaterThan(phases.find(p => p.kind === 'STORY')!.ms);
  });

  it('caps the cycle length at 8 minutes even when durationMin is much longer', () => {
    const short = buildCyclePhases(8);
    const long = buildCyclePhases(60);
    expect(long.reduce((s, p) => s + p.ms, 0)).toBe(short.reduce((s, p) => s + p.ms, 0));
  });

  it('scales the cycle down for a warm-up shorter than the base cycle length', () => {
    const phases = buildCyclePhases(2);
    expect(phases.reduce((s, p) => s + p.ms, 0)).toBe(2 * 60_000);
  });

  it('restricts to only the selected activities, still totalling the full cycle', () => {
    const phases = buildCyclePhases(8, ['REELS', 'EXPLORE']);
    expect(phases.map(p => p.kind)).toEqual(['REELS', 'EXPLORE']);
    expect(phases.reduce((s, p) => s + p.ms, 0)).toBe(8 * 60_000);
  });

  it('gives a single selected activity the entire cycle', () => {
    const phases = buildCyclePhases(8, ['FOLLOW_UNFOLLOW']);
    expect(phases).toEqual([{ kind: 'FOLLOW_UNFOLLOW', ms: 8 * 60_000 }]);
  });

  it('falls back to all activities when given an empty selection', () => {
    const phases = buildCyclePhases(8, []);
    expect(phases.map(p => p.kind)).toEqual(['STORY', 'REELS', 'EXPLORE', 'FOLLOW_UNFOLLOW']);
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

describe('runReelsActivity', () => {
  function fakePage() {
    return { goto: vi.fn().mockResolvedValue(undefined) } as any;
  }

  it('likes the reel only when the random roll falls within the like probability', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.1);
    expect(click).toHaveBeenCalledWith(expect.anything(), 'svg[aria-label="Like"]');
    expect(detail).toBe('liked a reel');
  });

  it('does not attempt to like outside the like probability window, most of the time', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.9);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
  });

  it('never likes when the LIKE activity is disabled, even inside the probability window', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.1, false);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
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
