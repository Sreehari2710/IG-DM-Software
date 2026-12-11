/**
 * Human-like Playwright interaction helpers, shared by the comment/DM
 * automation engine and the warm-up engine.
 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// Type text character by character with variable speed
async function humanType(page: import('playwright').Page, selector: string, text: string): Promise<void> {
  await page.focus(selector);
  for (const char of text) {
    await page.keyboard.type(char, { delay: randomBetween(60, 180) });
    // Random micro-pause every ~5 chars
    if (Math.random() < 0.2) await sleep(randomBetween(150, 400));
  }
}

// Simulate human scroll
async function humanScroll(page: import('playwright').Page): Promise<void> {
  const scrollAmount = randomBetween(200, 600);
  await page.mouse.wheel(0, scrollAmount);
  await sleep(randomBetween(500, 1200));
  await page.mouse.wheel(0, -randomBetween(50, 150));
  await sleep(randomBetween(300, 700));
}

// Random mouse wiggle before clicking. Returns whether an element was
// actually found and clicked, so callers can log what really happened.
async function humanClick(page: import('playwright').Page, selector: string): Promise<boolean> {
  const el = page.locator(selector).first();
  const count = await el.count().catch(() => 0);
  if (count === 0) return false;
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const box = await el.boundingBox();
  if (box) {
    const x = box.x + box.width / 2 + randomBetween(-5, 5);
    const y = box.y + box.height / 2 + randomBetween(-5, 5);
    await page.mouse.move(x + randomBetween(-20, 20), y + randomBetween(-20, 20));
    await sleep(randomBetween(100, 300));
    await page.mouse.move(x, y);
    await sleep(randomBetween(80, 200));
    await page.mouse.click(x, y);
  } else {
    await el.click();
  }
  return true;
}

// Detect CAPTCHA / login wall
async function detectChallenge(page: import('playwright').Page): Promise<boolean> {
  const url = page.url();
  if (url.includes('/challenge/') || url.includes('/accounts/login/') || url.includes('/checkpoint/')) {
    return true;
  }
  const challengeText = await page.$('text=suspicious').catch(() => null);
  const loginForm = await page.$('input[name="username"]').catch(() => null);
  if (challengeText || loginForm) return true;

  // An expired/invalidated session doesn't always redirect to /accounts/login/ —
  // Instagram can render the same URL with a logged-out nav (Log in / Sign up)
  // instead. Catch that case too, so automation doesn't mistake it for an
  // ordinary "element not found" failure.
  const loggedOutNav = await page.$('a:has-text("Log in")').catch(() => null);
  return !!loggedOutNav;
}

export { sleep, randomBetween, humanType, humanScroll, humanClick, detectChallenge };
