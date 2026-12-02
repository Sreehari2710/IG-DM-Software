import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('playwright-extra', () => ({
  chromium: { use: vi.fn(), launchPersistentContext: vi.fn().mockResolvedValue({ fake: 'context' }) },
}));
vi.mock('puppeteer-extra-plugin-stealth', () => ({ default: vi.fn() }));

import { chromium } from 'playwright-extra';
import { launchContext } from '../browserContext.js';

const launchPersistentContext = chromium.launchPersistentContext as unknown as ReturnType<typeof vi.fn>;

describe('launchContext', () => {
  beforeEach(() => launchPersistentContext.mockClear());

  it('passes the requested headless flag through to Playwright', async () => {
    await launchContext({ browserProfilePath: '/tmp/p', storageStatePath: null, proxyUrl: null }, true, '/tmp/profiles');
    expect(launchPersistentContext).toHaveBeenCalledWith('/tmp/p', expect.objectContaining({ headless: true }));
  });

  it('sets a proxy option when proxyUrl is provided', async () => {
    await launchContext({ browserProfilePath: '/tmp/p', storageStatePath: null, proxyUrl: 'http://x:1' }, true, '/tmp/profiles');
    expect(launchPersistentContext).toHaveBeenCalledWith('/tmp/p', expect.objectContaining({ proxy: { server: 'http://x:1' } }));
  });
});
