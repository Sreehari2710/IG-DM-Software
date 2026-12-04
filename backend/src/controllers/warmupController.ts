import { Request, Response } from 'express';
import prisma from '../lib/prisma.js';
import { startWarmup, stopWarmup, ALL_ACTIVITIES, type ActivityKind } from '../services/warmupEngine.js';

// ─── Start Warm-up ───────────────────────────────────────────────────────────
export const startWarmupHandler = async (req: Request, res: Response): Promise<void> => {
  const { userId, sessionId, durationMin, activities } = req.body as {
    userId: string;
    sessionId: string;
    durationMin: number;
    activities?: unknown;
  };

  if (!userId || !sessionId || !durationMin) {
    res.status(400).json({ error: 'userId, sessionId, and durationMin are required' });
    return;
  }
  if (typeof durationMin !== 'number' || !Number.isInteger(durationMin) || durationMin <= 0 || durationMin > 180) {
    res.status(400).json({ error: 'durationMin must be a whole number of minutes between 1 and 180' });
    return;
  }

  let selectedActivities: ActivityKind[] = ALL_ACTIVITIES;
  if (activities !== undefined) {
    if (
      !Array.isArray(activities) ||
      activities.length === 0 ||
      !activities.every((a) => ALL_ACTIVITIES.includes(a))
    ) {
      res.status(400).json({ error: `activities must be a non-empty array from: ${ALL_ACTIVITIES.join(', ')}` });
      return;
    }
    selectedActivities = activities as ActivityKind[];
  }

  try {
    const result = await startWarmup(userId, sessionId, durationMin, selectedActivities);
    if ('error' in result) {
      const isBusy = result.error.includes('running') || result.error.includes('finishing');
      res.status(isBusy ? 409 : 400).json({ error: result.error });
      return;
    }
    res.status(201).json(result);
  } catch (err) {
    console.error('[Warmup] Start error:', err);
    res.status(500).json({ error: 'Failed to start warm-up' });
  }
};

// ─── Stop Warm-up ────────────────────────────────────────────────────────────
export const stopWarmupHandler = async (req: Request, res: Response): Promise<void> => {
  const { warmupSessionId } = req.body as { warmupSessionId: string };

  if (!warmupSessionId) {
    res.status(400).json({ error: 'warmupSessionId is required' });
    return;
  }

  try {
    const result = await stopWarmup(warmupSessionId);
    if ('error' in result) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('[Warmup] Stop error:', err);
    res.status(500).json({ error: 'Failed to stop warm-up' });
  }
};

// ─── Get Warm-up Status ──────────────────────────────────────────────────────
export const getWarmupStatus = async (req: Request, res: Response): Promise<void> => {
  const { sessionId } = req.params as { sessionId: string };

  try {
    const row = await prisma.warmupSession.findFirst({
      where: { sessionId },
      orderBy: { startedAt: 'desc' },
    });

    if (!row) {
      res.json({ active: false });
      return;
    }

    res.json({
      active: row.status === 'RUNNING',
      warmupSessionId: row.id,
      status: row.status,
      startedAt: row.startedAt,
      durationMin: row.durationMin,
      activityLog: JSON.parse(row.activityLog),
      activities: JSON.parse((row as { activities?: string }).activities ?? JSON.stringify(ALL_ACTIVITIES)),
    });
  } catch (err) {
    console.error('[Warmup] Status error:', err);
    res.status(500).json({ error: 'Failed to get warm-up status' });
  }
};
