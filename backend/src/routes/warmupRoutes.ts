import { Router } from 'express';
import { startWarmupHandler, stopWarmupHandler, getWarmupStatus } from '../controllers/warmupController.js';

const router = Router();

router.post('/start', startWarmupHandler);
router.post('/stop', stopWarmupHandler);
router.get('/status/:sessionId', getWarmupStatus);

export default router;
