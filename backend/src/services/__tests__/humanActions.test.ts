import { describe, it, expect } from 'vitest';
import { randomBetween, detectChallenge } from '../humanActions.js';

describe('randomBetween', () => {
  it('always returns a value within [min, max] inclusive', () => {
    for (let i = 0; i < 200; i++) {
      const v = randomBetween(5, 10);
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThanOrEqual(10);
    }
  });
});

describe('detectChallenge', () => {
  it('returns true when the URL contains /challenge/', async () => {
    const page = { url: () => 'https://www.instagram.com/challenge/abc', $: async () => null } as any;
    expect(await detectChallenge(page)).toBe(true);
  });

  it('returns false for an ordinary feed URL with no login form present', async () => {
    const page = { url: () => 'https://www.instagram.com/reels/', $: async () => null } as any;
    expect(await detectChallenge(page)).toBe(false);
  });

  it('returns true when the page renders a logged-out "Log in" nav link on an ordinary URL', async () => {
    // Instagram sometimes doesn't redirect an expired session to /accounts/login/ —
    // it renders the same URL but with a logged-out nav (Log in / Sign up) instead.
    const page = {
      url: () => 'https://www.instagram.com/direct/new/',
      $: async (sel: string) => (sel === 'a:has-text("Log in")' ? {} : null),
    } as any;
    expect(await detectChallenge(page)).toBe(true);
  });
});
