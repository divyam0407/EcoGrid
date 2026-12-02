import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { authenticate, requireOrg, requireRole } from '../../middleware/auth';
import { config } from '../../config';
import { requireEntitlement } from '../organizations/subscription.service';
import { rateLimit } from '../../middleware/rate-limit';
import {
  createDatasetImport,
  getImportBatch,
  getImportHistory,
  getImportRejectionsCsv,
} from './import.controller';
import { confirmUploadSession, createUploadSession, discardUploadSession, getUploadSession, updateUploadMapping, uploadChunk, validateUploadSession } from './resumable-import';
import { inspectIBlendFiles } from './iblend-workspace';
import { getOccupancyImportSummary, inspectIBlendOccupancyFiles } from './occupancy-import';
import { inspectCampusCollection } from './campus-discovery.controller';
import { getHistoricalWeatherObservations, getWeatherImportSummary } from './weather-import';

fs.mkdirSync(config.importStorageDir, { recursive: true, mode: 0o700 });

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, config.importStorageDir),
  filename: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase() === '.csv' ? '.csv' : '.upload';
    callback(null, `${randomUUID()}${extension}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024, files: 4, fields: 16 } });
const router = Router();

router.use(authenticate, requireOrg);
router.post('/profiles/iblend/inspect', rateLimit({ windowMs: 60_000, max: 20 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), inspectIBlendFiles);
router.post('/discovery/inspect', rateLimit({ windowMs: 60_000, max: 20 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), inspectCampusCollection);
router.post('/profiles/iblend/occupancy/inspect', rateLimit({ windowMs: 60_000, max: 20 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), inspectIBlendOccupancyFiles);
router.get('/occupancy/summary', rateLimit({ windowMs: 60_000, max: 60 }), getOccupancyImportSummary);
router.get('/weather/summary', rateLimit({ windowMs: 60_000, max: 60 }), getWeatherImportSummary);
router.get('/weather/observations', rateLimit({ windowMs: 60_000, max: 120 }), getHistoricalWeatherObservations);
// Resumable binary uploads bypass JSON/urlencoded body parsing and stream directly to
// private disk staging. Every operation checks the session owner and organization.
router.post('/sessions', rateLimit({ windowMs: 60_000, max: 10 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), requireEntitlement('importsPerMonth'), createUploadSession);
router.get('/sessions/:sessionId', rateLimit({ windowMs: 60_000, max: 120 }), getUploadSession);
router.delete('/sessions/:sessionId', rateLimit({ windowMs: 60_000, max: 10 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), discardUploadSession);
router.patch('/sessions/:sessionId/files/:fileId/mapping', rateLimit({ windowMs: 60_000, max: 120 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), updateUploadMapping);
router.put('/sessions/:sessionId/files/:fileId/chunks', rateLimit({ windowMs: 60_000, max: 120 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), uploadChunk);
router.post('/sessions/:sessionId/validate', rateLimit({ windowMs: 60_000, max: 20 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), requireEntitlement('importsPerMonth'), validateUploadSession);
router.post('/sessions/:sessionId/confirm', rateLimit({ windowMs: 60_000, max: 5 }), requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']), requireEntitlement('importsPerMonth'), confirmUploadSession);
router.post(
  '/',
  requireRole(['ORG_ADMIN', 'ENERGY_MANAGER']),
  requireEntitlement('importsPerMonth'),
  upload.fields([
    { name: 'readings', maxCount: 1 },
    { name: 'metadata', maxCount: 1 },
    { name: 'weather', maxCount: 1 },
    { name: 'occupancy', maxCount: 1 },
  ]),
  createDatasetImport,
);
router.get('/', getImportHistory);
router.get('/:id/rejections.csv', getImportRejectionsCsv);
router.get('/:id', getImportBatch);

export default router;
