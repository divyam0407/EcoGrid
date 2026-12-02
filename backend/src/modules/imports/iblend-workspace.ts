import { Request, Response } from 'express';
import { prisma } from '../../config';
import { classifyIBlendFile, detectIBlendColumns, IBLEND_PROFILE, resolveIBlendSource } from './dataset-profiles';
import { deterministicCampusInterpretation } from './campus-discovery';

export async function inspectIBlendFiles(req: Request, res: Response) {
  const files = req.body?.files;
  if (!Array.isArray(files) || !files.length || files.length > 32) return res.status(400).json({ error: 'Provide 1–32 file summaries.' });
  try {
    const org=await prisma.organization.findUnique({where:{id:req.user!.organizationId},select:{name:true}});
    if(!org||!/\bIIIT\s+Delhi\b/i.test(org.name))return res.status(403).json({error:'Select the IIIT Delhi organization before inspecting I-BLEND files.'});
    const results = files.map((file: any,index: number) => {
      const name=typeof file?.name==='string'?file.name.slice(0,255):`File ${index+1}`;
      try {
        if(typeof file?.name!=='string'||file.name.length>255)return {name,kind:'UNKNOWN',status:'INSPECTION_ERROR',importable:false,inspectionError:'Filename must be text up to 255 characters.',detection:{confidence:'REVIEW',warnings:[]}};
        if(!Array.isArray(file.headers)||file.headers.length>200||file.headers.some((header:any)=>typeof header!=='string'||header.length>256))return {name,kind:'UNKNOWN',status:'INSPECTION_ERROR',importable:false,inspectionError:'Headers must contain at most 200 text columns, each no longer than 256 characters.',detection:{confidence:'REVIEW',warnings:[]}};
        if(!Array.isArray(file.samples)||file.samples.length>5||file.samples.some((sample:any)=>!sample||typeof sample!=='object'||Array.isArray(sample)))return {name,kind:'UNKNOWN',status:'INSPECTION_ERROR',importable:false,inspectionError:'Provide at most five sampled rows as column/value objects.',detection:{confidence:'REVIEW',warnings:[]}};
        const classification = classifyIBlendFile(file.name, file.headers);
        const detection = detectIBlendColumns(file.headers, file.samples);
        const discovery = deterministicCampusInterpretation({ name: file.name, headers: file.headers, samples: file.samples });
        const source = classification.buildingCode ? IBLEND_PROFILE.buildings.find((item) => item.code === classification.buildingCode) : undefined;
        const supportedSource = source && classification.sourceMeterId && resolveIBlendSource(source.code, classification.sourceMeterId);
        const importable = Boolean(supportedSource && ['BUILDING_MAINS', 'BUILDING_UPS'].includes(classification.kind) && detection.timestampColumn && detection.valueColumn && detection.unit && detection.measurementType && detection.timestampFormat);
        return {
          name, ...classification, detection, discovery,
          buildingName: source?.name, buildingExternalId: source ? `IBLEND_${source.code}` : undefined,
          meterName: classification.meterName, meterType: classification.meterType,
          importable,
          status: classification.kind === 'UNKNOWN' ? 'UNKNOWN' : classification.kind === 'COVERAGE_METADATA' ? 'SUPPORTING_METADATA' : classification.kind.includes('AGGREGATE') ? 'AGGREGATE_REVIEW' : classification.kind === 'TRANSFORMER' ? 'UNSUPPORTED_SCHEMA' : importable && detection.confidence === 'HIGH' ? 'AUTO_MAPPED' : 'NEEDS_REVIEW',
        };
      } catch {
        return {name,kind:'UNKNOWN',status:'INSPECTION_ERROR',importable:false,inspectionError:'Could not parse this file’s header/sample summary. Check the CSV header and select the file again.',detection:{confidence:'REVIEW',warnings:[]}};
      }
    });
    const hasBuildingAggregate = results.some((item: any) => item.kind === 'BUILDING_AGGREGATE');
    const hasIndividualBuildings = results.some((item: any) => item.kind === 'BUILDING_MAINS' || item.kind === 'BUILDING_UPS');
    const hasTransformerAggregate = results.some((item: any) => item.kind === 'TRANSFORMER_AGGREGATE');
    const hasTransformers = results.some((item: any) => item.kind === 'TRANSFORMER');
    const overlapWarnings: string[] = [];
    if (hasBuildingAggregate && hasIndividualBuildings) overlapWarnings.push('all_buildings_power.csv is selected with individual building files. The aggregate is excluded from energy import; verify that the selected granularity is intentional.');
    if (hasTransformerAggregate && hasTransformers) overlapWarnings.push('all_transformer_power.csv is selected with individual transformer files. Transformer files are currently excluded because the schema has no transformer asset model.');
    return res.json({ profile: { id: IBLEND_PROFILE.id, name: IBLEND_PROFILE.name, timezone: IBLEND_PROFILE.timezone, sourceUrl: IBLEND_PROFILE.sourceUrl, sourceLicense: IBLEND_PROFILE.sourceLicense }, interpretation: { provider: 'deterministic-fallback', aiProviderConfigured: false, message: 'No LLM interpretation provider is configured. Proposals use deterministic filename, header and sample rules and remain reviewable.' }, files: results, overlapWarnings });
  } catch { return res.status(500).json({ error: 'Could not verify the active organization for I-BLEND inspection. Check the backend database connection and retry.' }); }
}

export async function verifyIBlendAdmin(tx: any, user: { id: string; organizationId: string; role: string }) {
  const org = await tx.organization.findUnique({ where: { id: user.organizationId }, select: { id: true, name: true } });
  if (!org || !/\bIIIT\s+Delhi\b/i.test(org.name)) throw Object.assign(new Error('The active organization must be IIIT Delhi before creating I-BLEND campus structure.'), { status: 403 });
  const membership = await tx.organizationMember.findFirst({ where: { organizationId: org.id, userId: user.id, status: 'ACTIVE' }, select: { role: true } });
  if (!membership || membership.role !== 'ORG_ADMIN') throw Object.assign(new Error('An active ORG_ADMIN membership in the IIIT Delhi organization is required.'), { status: 403 });
  return org;
}

/** Creates/reuses the selected campus assets inside a short organization-scoped transaction. */
export async function ensureIBlendStructure(tx: any, organizationId: string, sources: Array<{ buildingCode: string; sourceMeterId: string }>) {
  // Serialize I-BLEND structure discovery for one organization so separate
  // upload sessions cannot race the find/create sequence for the same source IDs.
  // PostgreSQL advisory lock functions return `void`; selecting that directly makes
  // Prisma fail to deserialize the result. Project a scalar while retaining the
  // transaction-scoped lock until this short structure transaction commits.
  if (typeof tx.$queryRaw === 'function') await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${organizationId}, 0))`;
  const prepared = new Map<string, { buildingId: string; meterId: string; buildingName: string; meterName: string; buildingCode: string; sourceMeterId: string }>();
  for (const sourceKey of new Set(sources.map((source) => `${source.buildingCode}:${source.sourceMeterId}`))) {
    const [buildingCode, sourceMeterId] = sourceKey.split(':');
    const source = resolveIBlendSource(buildingCode, sourceMeterId);
    if (!source) throw new Error(`Unsupported I-BLEND source mapping: ${sourceKey}`);
    const externalId = `IBLEND_${source.building.code}`;
    const existingBuilding = await tx.building.findFirst({ where: { organizationId, externalId } });
    const building = existingBuilding || await tx.building.create({ data: {
      organizationId, name: source.building.name, externalId, siteId: 'IIITD_OKHLA',
      buildingType: source.building.code === 'LB' ? 'LIBRARY' : ['BH', 'GH'].includes(source.building.code) ? 'RESIDENTIAL' : 'ACADEMIC',
      primarySpaceUsage: source.building.code === 'LB' ? 'Library' : ['BH', 'GH'].includes(source.building.code) ? 'Residential' : 'Education',
      dataSource: 'IBLEND_REAL_WORLD',
    } });
    const existingMeter = await tx.meter.findFirst({ where: { organizationId, buildingId: building.id, externalMeterId: source.meter.externalMeterId } });
    const meter = existingMeter || await tx.meter.create({ data: {
      organizationId, buildingId: building.id, externalMeterId: source.meter.externalMeterId,
      meterName: source.meter.name, meterType: source.meter.type, unit: 'kWh', sourceType: 'MANUAL_CSV', dataSource: 'IBLEND_REAL_WORLD',
    } });
    prepared.set(sourceKey, { buildingId: building.id, meterId: meter.id, buildingName: building.name, meterName: meter.meterName, buildingCode, sourceMeterId });
  }
  return prepared;
}
