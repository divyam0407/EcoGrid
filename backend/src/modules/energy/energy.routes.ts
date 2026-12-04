import { Router } from 'express';
import multer from 'multer';
import {
  previewCsv,
  getEnergyReadings,
  getEnergySummary,
  getElectricityBills,
  createElectricityBill,
  getEnergyTrends,
  getBuildingComparison,
  getEnergySources,
  getTelemetryStatus,
  ingestTelemetry,
} from './energy.controller';
import { authenticate, requireOrg, requireRole } from '../../middleware/auth';
import { cacheAnalytics } from './analytics-cache';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

router.use(authenticate);

router.get('/telemetry/status', requireOrg, getTelemetryStatus);
router.post('/telemetry', requireOrg, requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), ingestTelemetry);
router.post('/preview', upload.single('file'), previewCsv);
router.post('/upload', (_req, res) => res.status(410).json({ error: 'CSV uploads now use the provenance-aware dataset import workflow at POST /api/v1/imports.' }));
router.get('/readings', getEnergyReadings);
router.get('/billing-reconciliations', requireOrg, getElectricityBills);
router.post('/billing-reconciliations', requireOrg, requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), createElectricityBill);
router.get('/sources', getEnergySources);
router.get('/summary', cacheAnalytics(), getEnergySummary);
router.get('/trends', cacheAnalytics(), getEnergyTrends);
router.get('/building-comparison', cacheAnalytics(), getBuildingComparison);

export default router;
