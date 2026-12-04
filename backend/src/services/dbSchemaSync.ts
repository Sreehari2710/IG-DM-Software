/**
 * Boot-time, additive schema sync for installs that predate a given table.
 * This project ships a pre-built template SQLite file for fresh installs
 * (see main.js) but has no migration runner for users upgrading an
 * existing `vudu_prod.db`, so new tables must be created idempotently here.
 */

import prisma from '../lib/prisma.js';

const WARMUP_SESSION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS "WarmupSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "durationMin" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "activityLog" TEXT NOT NULL DEFAULT '[]',
    "activities" TEXT NOT NULL DEFAULT '["STORY","REELS","EXPLORE","FOLLOW_UNFOLLOW","LIKE"]',
    CONSTRAINT "WarmupSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WarmupSession_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "InstagramSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`;

const WARMUP_SESSION_ACTIVITIES_COLUMN_SQL = `
ALTER TABLE "WarmupSession" ADD COLUMN "activities" TEXT NOT NULL DEFAULT '["STORY","REELS","EXPLORE","FOLLOW_UNFOLLOW","LIKE"]'`;

async function ensureWarmupSessionTable(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(WARMUP_SESSION_TABLE_SQL);
  } catch (err) {
    console.error('[DB] Failed to ensure WarmupSession table exists:', err);
  }
}

async function ensureWarmupSessionActivitiesColumn(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(WARMUP_SESSION_ACTIVITIES_COLUMN_SQL);
  } catch (err) {
    // Expected on every boot after the first: the column already exists.
    if (!String(err).includes('duplicate column')) {
      console.error('[DB] Failed to ensure WarmupSession.activities column exists:', err);
    }
  }
}

export { ensureWarmupSessionTable, ensureWarmupSessionActivitiesColumn };
