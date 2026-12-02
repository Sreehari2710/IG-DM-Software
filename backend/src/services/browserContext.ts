/**
 * Shared Playwright + Stealth browser-launch logic, used by the
 * comment/DM automation engine and the warm-up engine.
 */

import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { decryptString } from '../lib/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USER_DATA_PATH = process.env.USER_DATA_PATH || path.join(__dirname, '..', '..');

// Apply stealth once at module level
chromium.use(StealthPlugin());

// Spawns Electron's internal Node environment to download chromium browser binaries locally if missing
async function runSelfHealingInstaller(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let cliPath = '';
    try {
      cliPath = require.resolve('playwright-core/cli.js');
    } catch {
      try {
        cliPath = require.resolve('playwright/cli.js');
      } catch {
        cliPath = path.join(USER_DATA_PATH, 'node_modules', 'playwright-core', 'cli.js');
      }
    }

    console.log(`[Playwright Installer] Spawning installer from: ${cliPath}`);
    const child = spawn(process.execPath, [cliPath, 'install', 'chromium'], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1'
      }
    });

    child.stdout.on('data', (data) => console.log(`[Playwright Installer STDOUT]: ${data}`));
    child.stderr.on('data', (data) => console.error(`[Playwright Installer STDERR]: ${data}`));

    child.on('close', (code) => {
      if (code === 0) {
        console.log('[Playwright Installer] Success!');
        resolve(true);
      } else {
        console.error(`[Playwright Installer] Failed with code ${code}`);
        resolve(false);
      }
    });

    child.on('error', (spawnErr) => {
      console.error('[Playwright Installer] Spawn error:', spawnErr);
      resolve(false);
    });
  });
}

async function launchContext(
  session: {
    browserProfilePath: string | null;
    storageStatePath: string | null;
    proxyUrl: string | null;
  },
  headless: boolean,
  profilesDir: string
) {
  const profileDir = session.browserProfilePath ?? path.join(profilesDir, 'default');

  // Load and decrypt storage state if it exists
  let storageStateObj: Record<string, unknown> | undefined = undefined;
  if (session.storageStatePath && fs.existsSync(session.storageStatePath)) {
    try {
      const fileContent = fs.readFileSync(session.storageStatePath, 'utf8');
      if (session.storageStatePath.endsWith('.enc')) {
        const decrypted = decryptString(fileContent);
        storageStateObj = JSON.parse(decrypted);
      } else {
        // Fallback for legacy plain text json files
        storageStateObj = JSON.parse(fileContent);
      }
    } catch (err) {
      console.error('[Engine] Failed to load or decrypt storage state:', err);
    }
  }

  const options: Parameters<typeof chromium.launchPersistentContext>[1] = {
    headless,
    viewport: { width: 1280, height: 800 },
    storageState: storageStateObj,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  };

  // In production packaged environment, use the user's local Google Chrome installation
  // to avoid missing browser binary crashes and keep installer lightweight.
  if (process.env.NODE_ENV === 'production') {
    (options as Record<string, unknown>).channel = 'chrome';
  }

  if (session.proxyUrl) {
    (options as Record<string, unknown>).proxy = { server: session.proxyUrl };
  }

  let context;
  try {
    context = await chromium.launchPersistentContext(profileDir, options);
  } catch (err: any) {
    console.log('[Engine] Failed to launch with Chrome channel, trying default Chromium...', err);
    if (options && 'channel' in (options as any)) {
      delete (options as any).channel;
    }
    try {
      context = await chromium.launchPersistentContext(profileDir, options);
    } catch (innerErr: any) {
      console.error('[Engine] Playwright Chromium is missing. Running self-healing installer...', innerErr);
      const isInstalled = await runSelfHealingInstaller();
      if (isInstalled) {
        context = await chromium.launchPersistentContext(profileDir, options);
      } else {
        throw new Error('Chromium browser could not be launched or installed. Please ensure Google Chrome is installed on your machine.');
      }
    }
  }
  return context;
}

export { launchContext, runSelfHealingInstaller };
