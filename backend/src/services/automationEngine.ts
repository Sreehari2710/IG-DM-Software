/**
 * Automation Engine — Playwright + Stealth
 * Handles both Comment Bot and DM Bot with human-like simulation.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../lib/prisma.js';
import { launchContext } from './browserContext.js';
import { sleep, randomBetween, humanType, humanScroll, humanClick, detectChallenge } from './humanActions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Persistent and fully writable location for user profile folders (prevents read-only Program Files errors)
const USER_DATA_PATH = process.env.USER_DATA_PATH || path.join(__dirname, '..', '..');
const PROFILES_DIR = path.join(USER_DATA_PATH, 'profiles');

// ─── Comment Bot ─────────────────────────────────────────────────────────────
async function runCommentBot(
  page: import('playwright').Page,
  postUrl: string,
  comment: string
): Promise<{ success: boolean; error?: string }> {
  try {
    // Clean URL (remove any accidental concatenation)
    const cleanUrl = postUrl.trim();

    // Validate target URL to prevent browser hijacking or local file disclosure vulnerabilities
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      return { success: false, error: `Invalid URL format: "${cleanUrl}"` };
    }

    const isSecureProtocol = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
    const isInstagramDomain = parsedUrl.hostname === 'instagram.com' || parsedUrl.hostname.endsWith('.instagram.com');

    if (!isSecureProtocol || !isInstagramDomain) {
      return { success: false, error: `Security Block: Navigation to unauthorized host "${parsedUrl.hostname}" is blocked.` };
    }

    await page.goto(cleanUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(randomBetween(2000, 3000));

    // Check for CAPTCHA / login wall directly on target page load
    const challenged = await detectChallenge(page);
    if (challenged) {
      return { success: false, error: 'Login wall or CAPTCHA detected — campaign paused' };
    }

    // Scroll to load comments
    await humanScroll(page);
    await sleep(randomBetween(1500, 2500));

    // Selectors that can match either the real input box OR the placeholder fake box
    const initialSelectors = [
      'input[placeholder*="comment" i]',
      'input[placeholder*="Comment" i]',
      'input[placeholder*="Add a comment" i]',
      'input[placeholder*="Add a comment…" i]',
      'input[aria-label*="comment" i]',
      'textarea[placeholder*="comment" i]',
      'textarea[placeholder*="Comment" i]',
      'textarea[aria-label*="comment" i]',
      '[contenteditable="true"][aria-label*="comment" i]',
      '[contenteditable="true"][placeholder*="comment" i]',
      '[contenteditable="true"][placeholder*="Comment" i]',
      '[contenteditable="true"][data-lexical-editor="true"]',
      '[role="textbox"][aria-label*="comment" i]',
      'text="Add a comment..."',
      'text="Add a comment…"',
      'text="Add a comment"',
      'div[role="button"]:has-text("Add a comment")',
      'div:has-text("Add a comment")',
      'span:has-text("Add a comment")'
    ];

    // Helper function to find the first TRULY visible element using Playwright Locators
    const findVisibleElement = async (selectors: string[]) => {
      for (const selector of selectors) {
        try {
          const loc = page.locator(selector);
          const count = await loc.count().catch(() => 0);
          for (let i = 0; i < count; i++) {
            const el = loc.nth(i);
            if (await el.isVisible()) {
              return el;
            }
          }
        } catch {
          // ignore
        }
      }
      return null;
    };

    // First try: Find the comment box or placeholder initially
    let activeBox = await findVisibleElement(initialSelectors);
    
    // Second try: Click the speech bubble / comment icon to expand comment section on Reels if not visible
    if (!activeBox) {
      const expandSelectors = [
        'svg[aria-label*="Comment" i]',
        'svg[aria-label*="comment" i]',
        '[aria-label*="Comment" i]',
        'button[aria-label*="comment" i]',
        'span[aria-label*="comment" i]',
        '[role="button"]:has-text("Comment")',
      ];
      for (const sel of expandSelectors) {
        try {
          const loc = page.locator(sel);
          const count = await loc.count().catch(() => 0);
          let clicked = false;
          for (let i = 0; i < count; i++) {
            const el = loc.nth(i);
            if (await el.isVisible()) {
              await el.scrollIntoViewIfNeeded().catch(() => {});
              await sleep(300);
              await el.click({ timeout: 3000 });
              clicked = true;
              break;
            }
          }
          if (clicked) {
            await sleep(randomBetween(3000, 4500)); // wait for drawer animation to slide out
            break;
          }
        } catch {
          // ignore
        }
      }
      
      // Wait up to 10 seconds for the comment box or placeholder to become visible in the drawer
      const startTime = Date.now();
      while (Date.now() - startTime < 10000) {
        activeBox = await findVisibleElement(initialSelectors);
        if (activeBox) break;
        await sleep(1000);
      }
    }

    if (!activeBox) {
      return { success: false, error: `Comment box or placeholder not found on page (timed out waiting for drawer): ${page.url()}` };
    }

    // Scroll element into view if needed
    await activeBox.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(500);

    // Click the active box or placeholder to focus it or trigger mounting of the real input
    const box = await activeBox.boundingBox().catch(() => null);
    if (box) {
      const x = box.x + box.width / 2 + randomBetween(-5, 5);
      const y = box.y + box.height / 2 + randomBetween(-5, 5);
      await page.mouse.move(x + randomBetween(-10, 10), y + randomBetween(-10, 10));
      await sleep(randomBetween(100, 300));
      await page.mouse.move(x, y);
      await sleep(randomBetween(100, 200));
      await page.mouse.click(x, y);
    } else {
      await activeBox.click().catch(() => {});
    }

    // Wait a brief moment for React to mount/transition the real text editor input
    await sleep(randomBetween(1000, 1500));

    // Resolve the real, interactable textbox that was mounted after clicking
    const realInputSelectors = [
      'input[placeholder*="comment" i]',
      'input[placeholder*="Comment" i]',
      'input[placeholder*="Add a comment" i]',
      'input[placeholder*="Add a comment…" i]',
      'textarea[aria-label*="comment" i]',
      'textarea[placeholder*="comment" i]',
      'textarea[placeholder*="Comment" i]',
      '[contenteditable="true"][aria-label*="comment" i]',
      '[contenteditable="true"][placeholder*="comment" i]',
      '[contenteditable="true"][placeholder*="Comment" i]',
      '[contenteditable="true"][data-lexical-editor="true"]',
      '[role="textbox"]',
      'form textarea',
      'form [contenteditable="true"]',
      'form input'
    ];

    let realInput = await findVisibleElement(realInputSelectors);
    if (!realInput) {
      // Fallback: if dynamic editor resolution fails, use the activeBox we clicked
      realInput = activeBox;
    }

    // Type the comment character-by-character into the active, focused editor input
    await realInput.focus().catch(() => {});
    await sleep(200);

    const commentText = comment;
    for (const char of commentText) {
      await page.keyboard.type(char, { delay: randomBetween(65, 155) });
      if (Math.random() < 0.15) await sleep(randomBetween(150, 400));
    }

    await sleep(randomBetween(1000, 2000));

    // Click the dynamic "Post" button using our exact-text filter (guaranteed unique)
    let submitted = false;
    try {
      const exactPostBtn = page.locator('div[role="button"]').filter({ hasText: /^Post$/ }).first();
      if (await exactPostBtn.isVisible()) {
        await exactPostBtn.scrollIntoViewIfNeeded().catch(() => {});
        await sleep(300);
        
        const box = await exactPostBtn.boundingBox().catch(() => null);
        let clicked = false;
        try {
          await exactPostBtn.hover({ timeout: 1500 }).catch(() => {});
          await sleep(200);
          await exactPostBtn.click({ timeout: 2000 });
          clicked = true;
        } catch {
          if (box) {
            const x = box.x + box.width / 2 + randomBetween(-3, 3);
            const y = box.y + box.height / 2 + randomBetween(-3, 3);
            await page.mouse.move(x, y);
            await sleep(100);
            await page.mouse.click(x, y);
            clicked = true;
          }
        }
        if (!clicked) {
          await exactPostBtn.click({ force: true }).catch(() => {});
        }
        submitted = true;
      }
    } catch (err) {
      // ignore and proceed to fallback
    }

    if (!submitted) {
      // Fallback loop if exact match failed or wasn't visible
      const postBtnSels = [
        'div[role="button"]:has-text("Post")',
        '[role="button"]:has-text("Post")',
        'button:has-text("Post")',
        'button[type="submit"]',
      ];
      for (const sel of postBtnSels) {
        try {
          const loc = page.locator(sel);
          const count = await loc.count().catch(() => 0);
          for (let i = 0; i < count; i++) {
            const el = loc.nth(i);
            if (await el.isVisible()) {
              await el.scrollIntoViewIfNeeded().catch(() => {});
              await sleep(300);

              const box = await el.boundingBox().catch(() => null);
              let clicked = false;
              try {
                await el.hover({ timeout: 1500 }).catch(() => {});
                await sleep(200);
                await el.click({ timeout: 2000 });
                clicked = true;
              } catch {
                if (box) {
                  const x = box.x + box.width / 2 + randomBetween(-3, 3);
                  const y = box.y + box.height / 2 + randomBetween(-3, 3);
                  await page.mouse.move(x, y);
                  await sleep(100);
                  await page.mouse.click(x, y);
                  clicked = true;
                }
              }

              if (!clicked) {
                await el.click({ force: true }).catch(() => {});
              }
              
              submitted = true;
              break;
            }
          }
          if (submitted) break;
        } catch {
          // ignore
        }
      }
    }

    if (!submitted) {
      await page.keyboard.press('Enter');
    }

    // Wait for Instagram network request to finish and DOM update
    await sleep(randomBetween(5000, 7000));

    // Enforce verification: check if the comment is visible on the page
    const commentSelector = `span:has-text("${commentText}")`;
    const commentLoc = page.locator(commentSelector);
    let isCommentVisible = false;
    try {
      isCommentVisible = await commentLoc.first().isVisible();
    } catch {
      // ignore
    }

    if (isCommentVisible) {
      return { success: true };
    } else {
      // Capture a screenshot of the failure for diagnostic purposes so user can see exactly why it failed
      const errorScreenshotPath = path.join(__dirname, '..', 'comment_error.png');
      await page.screenshot({ path: errorScreenshotPath }).catch(() => {});
      return { success: false, error: `Verification failed: Comment was typed but "Post" button click did not publish it. A screenshot has been saved to "backend/comment_error.png".` };
    }
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

// Types a (possibly multi-line) message into whatever input is already
// focused. A literal '\n' character sent via page.keyboard.type() is
// interpreted as the Enter key by Instagram's message box, which submits
// the message early instead of inserting a line break — so each line
// of a template was being sent as its own separate DM. Shift+Enter inserts
// a line break without submitting. Does not send the message; the caller
// presses the final Enter once typing is done.
export async function typeMultilineMessage(page: import('playwright').Page, message: string): Promise<void> {
  const lines = message.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const char of lines[i]) {
      await page.keyboard.type(char, { delay: randomBetween(70, 170) });
      if (Math.random() < 0.15) await sleep(randomBetween(200, 500));
    }
    if (i < lines.length - 1) {
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      await sleep(randomBetween(150, 400));
    }
  }
}

// JobQueue.message holds the ordered sequence of messages a DM campaign
// should send to every target (the "Message 1" / "+ Add message" UI), stored
// as a JSON array. Older jobs created before this existed still have a plain
// string in that column, so a failed/non-array parse is treated as one
// single message rather than an error.
export function parseMessageSequence(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // not JSON — legacy plain-string job
  }
  return [raw];
}

// Sends each message in the sequence as its own DM bubble, in order — e.g.
// "Message 1" then "Message 2" — the same way a human sends a quick reach-out
// as several short messages instead of one long one. Assumes the message box
// is already focused.
// Instagram allows exactly one message request to a stranger; sending a
// second message to the same still-unaccepted thread triggers the "can't
// receive your message" block - even though the first message went through
// fine. So this has to be re-checked before every message after the first,
// not just once before the whole sequence starts.
const RESTRICTED_SELECTOR = 'text=/can.?t receive your message/i';

export async function sendDmMessages(
  page: import('playwright').Page,
  messages: string[]
): Promise<{ sentCount: number; blocked: boolean }> {
  for (let i = 0; i < messages.length; i++) {
    if (i > 0) {
      const blocked = await page.$(RESTRICTED_SELECTOR).catch(() => null);
      if (blocked) {
        return { sentCount: i, blocked: true };
      }
    }

    await typeMultilineMessage(page, messages[i]);
    await sleep(randomBetween(800, 1500));
    await page.keyboard.press('Enter');
    await sleep(randomBetween(1500, 3000));
    if (i < messages.length - 1) {
      await sleep(randomBetween(1000, 2500));
    }
  }
  return { sentCount: messages.length, blocked: false };
}

// ─── DM Bot ──────────────────────────────────────────────────────────────────
async function runDMBot(
  page: import('playwright').Page,
  username: string,
  rawMessage: string
): Promise<{ success: boolean; error?: string }> {
  const messages = parseMessageSequence(rawMessage);
  try {
    // Navigate to new DM page
    await page.goto('https://www.instagram.com/direct/new/', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await sleep(randomBetween(2000, 3500));

    // Check for CAPTCHA / login wall directly on target page load
    const challenged = await detectChallenge(page);
    if (challenged) {
      return { success: false, error: 'Login wall or CAPTCHA detected — campaign paused' };
    }


    // Search for the user
    const searchSelectors = [
      'input[placeholder*="Search" i]',
      'input[name="queryBox"]',
      'input[aria-label*="Search" i]',
    ];
    let searchFound = false;
    for (const sel of searchSelectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        await humanClick(page, sel);
        await sleep(randomBetween(500, 1000));
        await humanType(page, sel, username);
        await sleep(randomBetween(1500, 2500));
        searchFound = true;
        break;
      }
    }

    if (!searchFound) {
      return { success: false, error: 'Search box not found on DM page' };
    }

    // Click the matching result
    const resultSelectors = [
      `span:has-text("${username}")`,
      `div:has-text("${username}")`,
      `[role="option"]:has-text("${username}")`,
      `button:has-text("${username}")`,
      `[role="button"]:has-text("${username}")`,
    ];

    let resultClicked = false;
    for (const sel of resultSelectors) {
      try {
        const loc = page.locator(sel);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
          const el = loc.nth(i);
          if (await el.isVisible()) {
            await el.scrollIntoViewIfNeeded().catch(() => {});
            await sleep(300);
            await el.click({ timeout: 3000 });
            resultClicked = true;
            console.log(`[Engine] Clicked search result row for: ${username}`);
            break;
          }
        }
        if (resultClicked) break;
      } catch (err) {
        // ignore
      }
    }

    if (!resultClicked) {
      return { success: false, error: `User "${username}" not found in search results` };
    }

    await sleep(randomBetween(1000, 1800));

    // Click Next / Chat button
    const nextSelectors = [
      'button:has-text("Next")',
      'button:has-text("Chat")',
      'div[role="button"]:has-text("Next")',
      'div:has-text("Next")',
      'div:has-text("Chat")',
    ];
    let nextClicked = false;
    for (const sel of nextSelectors) {
      try {
        const loc = page.locator(sel);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
          const el = loc.nth(i);
          if (await el.isVisible()) {
            await el.scrollIntoViewIfNeeded().catch(() => {});
            await sleep(300);
            await el.click({ timeout: 3000 });
            nextClicked = true;
            console.log('[Engine] Clicked Next/Chat button!');
            break;
          }
        }
        if (nextClicked) break;
      } catch {
        // ignore
      }
    }

    await sleep(randomBetween(1500, 3000));

    // Some accounts only accept DM requests from people they already follow
    // (or this thread already has an unaccepted request sitting in it from a
    // prior run). Instagram still opens the thread but shows this banner
    // instead of delivering anything — without this check we'd type/send
    // into a chat the recipient will never see and wrongly mark the job DONE.
    const restricted = await page.$(RESTRICTED_SELECTOR).catch(() => null);
    if (restricted) {
      // Instagram's own suggestion for this wall is "it may help to follow
      // them" - try that, then re-check once before giving up on this target.
      await humanClick(page, 'button:has-text("Follow")').catch(() => false);
      await sleep(randomBetween(1500, 2500));

      const stillRestricted = await page.$(RESTRICTED_SELECTOR).catch(() => null);
      if (stillRestricted) {
        return {
          success: false,
          error: `"${username}" restricts DMs to accounts they follow — followed them, but message still couldn't be delivered (not a bug, skip this target)`,
        };
      }
    }

    // Type and send the message
    const msgSelectors = [
      'textarea[placeholder*="Message" i]',
      '[contenteditable="true"][aria-label*="Message" i]',
      '[role="textbox"]',
    ];

    let messageSent = false;
    let sendResult: { sentCount: number; blocked: boolean } | null = null;
    for (const sel of msgSelectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        await humanClick(page, sel);
        await sleep(randomBetween(500, 1000));
        sendResult = await sendDmMessages(page, messages);
        messageSent = true;
        break;
      }
    }

    if (!messageSent || !sendResult) {
      return { success: false, error: 'Message input not found' };
    }

    if (sendResult.blocked) {
      // Instagram only allows one message request before the recipient
      // accepts - this hit that wall partway through the sequence. Follow
      // and try to finish the remaining messages once before giving up.
      await humanClick(page, 'button:has-text("Follow")').catch(() => false);
      await sleep(randomBetween(1500, 2500));

      const partialError = (totalSent: number) => ({
        success: false as const,
        error: `Sent ${totalSent}/${messages.length} messages to "${username}" before Instagram blocked further messages until they accept the request — followed them, but still blocked (not a bug, partial delivery)`,
      });

      // sendDmMessages only re-checks the banner from the *second* message of
      // whatever array it's given, so the resumed (remaining) array needs its
      // own check before its first message too, or a still-blocked thread
      // would silently get typed into again.
      const stillBlockedAfterFollow = await page.$(RESTRICTED_SELECTOR).catch(() => null);
      if (stillBlockedAfterFollow) {
        return partialError(sendResult.sentCount);
      }

      const remaining = messages.slice(sendResult.sentCount);
      const retryResult = await sendDmMessages(page, remaining);
      const totalSent = sendResult.sentCount + retryResult.sentCount;

      if (retryResult.blocked) {
        return partialError(totalSent);
      }
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

// ─── Public: Run a single job ─────────────────────────────────────────────────
export async function runInteraction(jobId: string): Promise<void> {
  const job = await prisma.jobQueue.findUnique({
    where: { id: jobId },
    include: {
      campaign: {
        include: {
          session: true,
        },
      },
    },
  });

  if (!job) return;

  const { campaign } = job;
  const { session } = campaign;

  let context: Awaited<ReturnType<typeof launchContext>> | null = null;

  try {
    const isHeadless = true;
    context = await launchContext(session, isHeadless, PROFILES_DIR);
    const page = await context.newPage();

    let result: { success: boolean; error?: string };

    if (campaign.type === 'COMMENT') {
      result = await runCommentBot(page, job.interactionId, job.message);
    } else if (campaign.type === 'DM') {
      result = await runDMBot(page, job.interactionId, job.message);
    } else {
      result = { success: false, error: `Unknown campaign type: ${campaign.type}` };
    }

    const isChallenge = result.error?.includes('Login wall or CAPTCHA detected') ?? false;
    if (isChallenge) {
      await prisma.campaign.update({ where: { id: campaign.id }, data: { status: 'PAUSED' } }).catch(() => {});
      // The saved session looked "connected" but Instagram no longer accepts it
      // (expired / force-logged-out). Flip it off so the Dashboard reflects
      // reality and the user knows to reconnect, instead of every future job
      // in every campaign failing with a confusing per-target error.
      await prisma.instagramSession.update({ where: { id: session.id }, data: { isActive: false } }).catch(() => {});
    }

    const errorMsg = isChallenge
      ? 'Instagram session expired or requires login — please reconnect your Instagram account. Campaign paused.'
      : result.error ?? null;

    await prisma.jobQueue.update({
      where: { id: jobId },
      data: {
        status: result.success ? 'DONE' : 'FAILED',
        errorMsg,
        executedAt: new Date(),
        retries: { increment: result.success ? 0 : 1 },
      },
    });

    console.log(`[Engine] Job ${jobId} — ${result.success ? '✅ DONE' : `❌ FAILED: ${result.error}`}`);
  } catch (err) {
    console.error(`[Engine] Job ${jobId} threw an exception:`, err);
    await prisma.jobQueue.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMsg: String(err),
        executedAt: new Date(),
        retries: { increment: 1 },
      },
    });
  } finally {
    if (context) {
      // Prevent context.close() from hanging the worker thread indefinitely on Windows
      await Promise.race([
        context.close(),
        new Promise((resolve) => setTimeout(resolve, 5000))
      ]).catch(() => {});
    }
  }
}
