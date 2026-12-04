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

import { appendActivityLog, buildCyclePhases, shouldContinue, recoverStaleWarmups, dismissOnetapPrompt, runReelsActivity, runExploreActivity, runStoryActivity } from '../warmupEngine.js';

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
  it('splits a cycle into STORY, REELS, EXPLORE in that order', () => {
    const phases = buildCyclePhases(8);
    expect(phases.map(p => p.kind)).toEqual(['STORY', 'REELS', 'EXPLORE']);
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
    const phases = buildCyclePhases(8, ['EXPLORE']);
    expect(phases).toEqual([{ kind: 'EXPLORE', ms: 8 * 60_000 }]);
  });

  it('falls back to all activities when given an empty selection', () => {
    const phases = buildCyclePhases(8, []);
    expect(phases.map(p => p.kind)).toEqual(['STORY', 'REELS', 'EXPLORE']);
  });

  it('gives REELS the whole cycle when only FOLLOW_UNFOLLOW is selected, since that toggle only does anything on reels', () => {
    const phases = buildCyclePhases(8, ['FOLLOW_UNFOLLOW']);
    expect(phases).toEqual([{ kind: 'REELS', ms: 8 * 60_000 }]);
  });

  it('gives REELS the whole cycle when only LIKE is selected, since that toggle only does anything on reels', () => {
    const phases = buildCyclePhases(8, ['LIKE']);
    expect(phases).toEqual([{ kind: 'REELS', ms: 8 * 60_000 }]);
  });

  it('gives REELS the whole cycle when both LIKE and FOLLOW_UNFOLLOW are selected with no other activity', () => {
    const phases = buildCyclePhases(8, ['LIKE', 'FOLLOW_UNFOLLOW']);
    expect(phases).toEqual([{ kind: 'REELS', ms: 8 * 60_000 }]);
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
    const detail = await runReelsActivity(fakePage(), click, () => 0.1, true, false);
    expect(click).toHaveBeenCalledWith(expect.anything(), 'svg[aria-label="Like"]');
    expect(detail).toBe('liked a reel');
  });

  it('does not attempt to like outside the like probability window, most of the time', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.9, true, false);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
  });

  it('never likes when the LIKE activity is disabled, even inside the probability window', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.1, false, false);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
  });

  it('follows the reel creator only when the random roll falls within the follow probability', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.1, false, true);
    expect(click).toHaveBeenCalledWith(expect.anything(), ':text-is("Follow")');
    expect(detail).toBe('followed the reel creator');
  });

  it('does not attempt to follow outside the follow probability window, most of the time', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.9, false, true);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
  });

  it('never follows when the FOLLOW_UNFOLLOW activity is disabled, even inside the probability window', async () => {
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runReelsActivity(fakePage(), click, () => 0.1, false, false);
    expect(click).not.toHaveBeenCalled();
    expect(detail).toBe('scrolled through reels');
  });

  it('never unfollows: only ever clicks the Follow control, never Unfollow/Following', async () => {
    const click = vi.fn().mockResolvedValue(true);
    await runReelsActivity(fakePage(), click, () => 0.1, false, true);
    expect(click.mock.calls.every(([, selector]) => !String(selector).match(/Unfollow|Following/))).toBe(true);
  });

  it('navigates to /reels/ on the first tick of a phase', async () => {
    const page = fakePage();
    await runReelsActivity(page, vi.fn().mockResolvedValue(false), () => 0.9, false, false, true);
    expect(page.goto).toHaveBeenCalledWith('https://www.instagram.com/reels/', expect.anything());
  });

  it('does not re-navigate on later ticks of the same phase', async () => {
    const page = fakePage();
    await runReelsActivity(page, vi.fn().mockResolvedValue(false), () => 0.9, false, false, false);
    expect(page.goto).not.toHaveBeenCalled();
  });
});

describe('runStoryActivity', () => {
  function fakePage() {
    return {
      goto: vi.fn().mockResolvedValue(undefined),
      keyboard: { press: vi.fn().mockResolvedValue(undefined) },
    } as any;
  }

  it('opens the story tray by navigating home on the first tick of a phase', async () => {
    const page = fakePage();
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runStoryActivity(page, click, true);
    expect(page.goto).toHaveBeenCalledWith('https://www.instagram.com/', expect.anything());
    expect(click).toHaveBeenCalledWith(page, 'canvas, [aria-label*="Story" i]');
    expect(detail).toBe('viewed a story');
  });

  it('advances with ArrowRight on later ticks instead of reopening the same account\'s first story', async () => {
    const page = fakePage();
    const click = vi.fn().mockResolvedValue(true);
    const detail = await runStoryActivity(page, click, false);
    expect(page.goto).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(page.keyboard.press).toHaveBeenCalledWith('ArrowRight');
    expect(detail).toBe('viewed a story');
  });
});

describe('runExploreActivity', () => {
  function fakePage() {
    return {
      goto: vi.fn().mockResolvedValue(undefined),
      mouse: { wheel: vi.fn().mockResolvedValue(undefined) },
    } as any;
  }

  it('navigates to /explore/ on the first tick of a phase', async () => {
    const page = fakePage();
    await runExploreActivity(page, true, () => 0);
    expect(page.goto).toHaveBeenCalledWith('https://www.instagram.com/explore/', expect.anything());
  });

  it('does not re-navigate on later ticks, just keeps scrolling the loaded grid', async () => {
    const page = fakePage();
    await runExploreActivity(page, false, () => 0);
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('scrolls in a burst of several flicks per tick instead of one scroll that bounces back', async () => {
    const page = fakePage();
    await runExploreActivity(page, false, () => 0.99); // top of range -> max flicks (4)
    expect(page.mouse.wheel).toHaveBeenCalledTimes(4);
    for (const [, amount] of page.mouse.wheel.mock.calls) {
      expect(amount).toBeGreaterThan(0); // every flick scrolls downward, never back up
    }
  });

  it('never scrolls backward (no negative wheel delta)', async () => {
    const page = fakePage();
    await runExploreActivity(page, false, () => 0);
    expect(page.mouse.wheel.mock.calls.every(([, amount]: [number, number]) => amount > 0)).toBe(true);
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
