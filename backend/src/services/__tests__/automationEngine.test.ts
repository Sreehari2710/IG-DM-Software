import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findUnique, updateCampaign, updateJobQueue, updateSession, launchContext, detectChallenge, humanClick } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateCampaign: vi.fn().mockResolvedValue({}),
  updateJobQueue: vi.fn().mockResolvedValue({}),
  updateSession: vi.fn().mockResolvedValue({}),
  launchContext: vi.fn(),
  detectChallenge: vi.fn(),
  humanClick: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../lib/prisma.js', () => ({
  default: {
    jobQueue: { findUnique, update: updateJobQueue },
    campaign: { update: updateCampaign },
    instagramSession: { update: updateSession },
  },
}));

vi.mock('../browserContext.js', () => ({ launchContext }));

vi.mock('../humanActions.js', () => ({
  sleep: vi.fn().mockResolvedValue(undefined),
  randomBetween: vi.fn().mockReturnValue(100),
  humanType: vi.fn().mockResolvedValue(undefined),
  humanScroll: vi.fn().mockResolvedValue(undefined),
  humanClick,
  detectChallenge,
}));

import { runInteraction, typeMultilineMessage, parseMessageSequence, sendDmMessages } from '../automationEngine.js';

function fakePage() {
  return {
    goto: vi.fn().mockResolvedValue(undefined),
    $: vi.fn().mockResolvedValue(null),
    locator: vi.fn().mockReturnValue({ count: vi.fn().mockResolvedValue(0) }),
    keyboard: {
      type: vi.fn().mockResolvedValue(undefined),
      press: vi.fn().mockResolvedValue(undefined),
      down: vi.fn().mockResolvedValue(undefined),
      up: vi.fn().mockResolvedValue(undefined),
    },
  };
}

function fakeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    interactionId: 'monica.sharma37',
    message: 'hey',
    campaign: {
      id: 'camp-1',
      type: 'DM',
      session: { id: 'sess-1', browserProfilePath: null, storageStatePath: null, proxyUrl: null },
    },
    ...overrides,
  };
}

describe('runInteraction — expired session handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deactivates the Instagram session and writes a clear error when a login wall is detected', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(true);
    const page = fakePage();
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(updateSession).toHaveBeenCalledWith({
      where: { id: 'sess-1' },
      data: { isActive: false },
    });

    const jobUpdateArg = updateJobQueue.mock.calls[0][0];
    expect(jobUpdateArg.data.status).toBe('FAILED');
    expect(jobUpdateArg.data.errorMsg).toMatch(/reconnect/i);

    expect(updateCampaign).toHaveBeenCalledWith({ where: { id: 'camp-1' }, data: { status: 'PAUSED' } });
  });

  it('does not touch the session when the job fails for an unrelated reason', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(false);
    const page = fakePage();
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(updateSession).not.toHaveBeenCalled();
  });
});

describe('runDMBot — recipients who restrict message requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function fakeRestrictedPage() {
    const page = fakePage();
    page.$ = vi.fn().mockImplementation((sel: string) => {
      if (/search/i.test(sel)) return Promise.resolve({});
      if (/receive your message/i.test(sel)) return Promise.resolve({});
      return Promise.resolve(null);
    });
    page.locator = vi.fn().mockReturnValue({
      count: vi.fn().mockResolvedValue(1),
      nth: vi.fn().mockReturnValue({
        isVisible: vi.fn().mockResolvedValue(true),
        scrollIntoViewIfNeeded: vi.fn().mockResolvedValue(undefined),
        click: vi.fn().mockResolvedValue(undefined),
      }),
    });
    return page;
  }

  it('follows the account and still reports failure when the restriction does not clear', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(false);
    const page = fakeRestrictedPage();
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(humanClick).toHaveBeenCalledWith(page, expect.stringContaining('Follow'));
    expect(page.keyboard.type).not.toHaveBeenCalled();
    const jobUpdateArg = updateJobQueue.mock.calls[0][0];
    expect(jobUpdateArg.data.status).toBe('FAILED');
    expect(jobUpdateArg.data.errorMsg).toMatch(/restrict|follow/i);
  });

  it('sends the message after following, once the restriction banner clears', async () => {
    findUnique.mockResolvedValue(fakeJob());
    detectChallenge.mockResolvedValue(false);
    const page = fakePage();
    let restrictionChecks = 0;
    page.$ = vi.fn().mockImplementation((sel: string) => {
      if (/search/i.test(sel)) return Promise.resolve({});
      if (/receive your message/i.test(sel)) {
        restrictionChecks++;
        return Promise.resolve(restrictionChecks === 1 ? {} : null);
      }
      if (/message/i.test(sel)) return Promise.resolve({});
      return Promise.resolve(null);
    });
    page.locator = vi.fn().mockReturnValue({
      count: vi.fn().mockResolvedValue(1),
      nth: vi.fn().mockReturnValue({
        isVisible: vi.fn().mockResolvedValue(true),
        scrollIntoViewIfNeeded: vi.fn().mockResolvedValue(undefined),
        click: vi.fn().mockResolvedValue(undefined),
      }),
    });
    launchContext.mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined) });

    await runInteraction('job-1');

    expect(humanClick).toHaveBeenCalledWith(page, expect.stringContaining('Follow'));
    expect(page.keyboard.type).toHaveBeenCalled();
    const jobUpdateArg = updateJobQueue.mock.calls[0][0];
    expect(jobUpdateArg.data.status).toBe('DONE');
  });
});

describe('typeMultilineMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('never types a literal newline character (which Instagram sends as Enter)', async () => {
    const page = fakePage();
    await typeMultilineMessage(page as any, 'line one\nline two\nline three');

    const typedChars = page.keyboard.type.mock.calls.map((c: unknown[]) => c[0]);
    expect(typedChars).not.toContain('\n');
    expect(typedChars.join('')).toBe('line oneline twoline three');
  });

  it('inserts a Shift+Enter between lines instead of sending early (no final send here — caller sends)', async () => {
    const page = fakePage();
    await typeMultilineMessage(page as any, 'line one\nline two');

    // Shift held down exactly once per line break (1 break for 2 lines)
    expect(page.keyboard.down).toHaveBeenCalledTimes(1);
    expect(page.keyboard.down).toHaveBeenCalledWith('Shift');
    expect(page.keyboard.up).toHaveBeenCalledTimes(1);
    expect(page.keyboard.up).toHaveBeenCalledWith('Shift');

    // The one 'Enter' press here is the shift+enter line break, not a send
    const enterPresses = page.keyboard.press.mock.calls.filter((c: unknown[]) => c[0] === 'Enter');
    expect(enterPresses.length).toBe(1);
  });

  it('does nothing extra for a single-line message (no shift+enter, no Enter press at all)', async () => {
    const page = fakePage();
    await typeMultilineMessage(page as any, 'hey there');

    expect(page.keyboard.down).not.toHaveBeenCalled();
    expect(page.keyboard.up).not.toHaveBeenCalled();
    expect(page.keyboard.press).not.toHaveBeenCalled();
  });
});

describe('parseMessageSequence', () => {
  it('parses a JSON array of ordered messages (the new Message 1 / + Add message format)', () => {
    const raw = JSON.stringify(['Hey, reaching out', 'Here is the rate card']);
    expect(parseMessageSequence(raw)).toEqual(['Hey, reaching out', 'Here is the rate card']);
  });

  it('falls back to a single-item array for a plain-string legacy job (pre-upgrade data)', () => {
    expect(parseMessageSequence('hey there')).toEqual(['hey there']);
  });

  it('falls back to a single-item array for invalid JSON', () => {
    expect(parseMessageSequence('not { json')).toEqual(['not { json']);
  });
});

describe('sendDmMessages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends each message in the sequence as its own bubble, in order, with Enter between each', async () => {
    const page = fakePage();
    await sendDmMessages(page as any, ['first message', 'second message', 'third message']);

    // Enter pressed exactly 3 times — once per bubble sent
    const enterPresses = page.keyboard.press.mock.calls.filter((c: unknown[]) => c[0] === 'Enter');
    expect(enterPresses.length).toBe(3);

    const typedChars = page.keyboard.type.mock.calls.map((c: unknown[]) => c[0]).join('');
    expect(typedChars).toBe('first messagesecond messagethird message');
  });

  it('sends a single message with exactly one Enter press', async () => {
    const page = fakePage();
    await sendDmMessages(page as any, ['only message']);

    const enterPresses = page.keyboard.press.mock.calls.filter((c: unknown[]) => c[0] === 'Enter');
    expect(enterPresses.length).toBe(1);
  });
});
