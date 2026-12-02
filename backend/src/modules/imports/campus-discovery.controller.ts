import { Request, Response } from 'express';
import { prisma } from '../../config';
import { reconcileCampusFiles, type CampusFileSummary } from './campus-discovery';

export async function inspectCampusCollection(req: Request, res: Response) {
  const organizationId = req.user?.organizationId;
  if (!organizationId) return res.status(401).json({ error: 'An authenticated active organization is required for campus discovery.' });
  const files = req.body?.files;
  if (!Array.isArray(files) || files.length < 1 || files.length > 32) return res.status(400).json({ error: 'Provide 1–32 file summaries for campus discovery.' });
  const summaries: CampusFileSummary[] = [];
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (!file || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 255 || !Array.isArray(file.headers) || file.headers.length > 200 || file.headers.some((value: unknown) => typeof value !== 'string' || value.length > 256) || !Array.isArray(file.samples) || file.samples.length > 5) {
      return res.status(400).json({ error: `File ${index + 1} must provide a filename, at most 200 headers and at most five sample rows.` });
    }
    const samples: Record<string, string>[] = [];
    for (const sample of file.samples) {
      if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return res.status(400).json({ error: `File ${index + 1} contains an invalid sample row.` });
      const row: Record<string, string> = {};
      for (const [header, value] of Object.entries(sample)) {
        if (typeof value !== 'string' || value.length > 256 || !file.headers.includes(header)) return res.status(400).json({ error: `File ${index + 1} sample contains an invalid or oversized value.` });
        row[header] = value;
      }
      samples.push(row);
    }
    summaries.push({ name: file.name.trim(), headers: file.headers, samples });
  }
  try {
    const [organization, buildings] = await Promise.all([
      prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } }),
      prisma.building.findMany({ where: { organizationId }, select: { id: true, name: true, externalId: true, meters: { select: { id: true, meterName: true, externalMeterId: true, meterType: true } } } }),
    ]);
    if (!organization) return res.status(403).json({ error: 'Select an active campus organization before discovery.' });
    return res.json({ organization: { name: organization.name }, interpreter: { name: 'deterministic-fallback', aiProviderConfigured: false, explanation: 'No LLM provider is configured. Proposals use deterministic source profiles, headers and bounded samples.' }, files: reconcileCampusFiles(summaries, buildings, organization.name) });
  } catch {
    return res.status(500).json({ error: 'Campus discovery could not load organization-scoped building and meter records.', requestId: req.requestId });
  }
}
