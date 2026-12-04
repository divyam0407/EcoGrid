import { Request, Response } from 'express';
import { prisma } from '../../config';
import { parseTimestamp } from '../schedules/schedule.controller';

const numeric = (value: unknown, label: string, nullable = false) => {
  if (nullable && value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be a non-negative finite value.`);
  return n;
};
const signedNumeric = (value: unknown, label: string) => { const n = Number(value); if (!Number.isFinite(n)) throw new Error(`${label} must be a finite number.`); return n; };
const time = (value: unknown) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const endTime = (value: unknown) => time(value) || value === '24:00';
function periodsFrom(input: any, energyUnit = 'KWH', timezone = 'UTC') {
  if (!Array.isArray(input)) throw new Error('Tariff periods must be an array.');
  const periods = input.map((p, i) => {
    if (!time(p.startTime) || !endTime(p.endTime) || p.startTime === p.endTime) throw new Error(`Tariff period ${i + 1} needs valid distinct local start and end times.`);
    if (!['ALL', 'WEEKDAY', 'WEEKEND'].includes(p.dayType || 'ALL')) throw new Error(`Tariff period ${i + 1} has an unsupported day type.`);
    if (typeof p.periodName !== 'string' || !p.periodName.trim()) throw new Error(`Tariff period ${i + 1} needs a name.`);
    const adjustmentType = p.adjustmentType || 'ABSOLUTE';
    if (!['ABSOLUTE','PERCENTAGE'].includes(adjustmentType)) throw new Error(`Tariff period ${i + 1} has unsupported adjustment type.`);
    const unit = p.energyUnit || energyUnit;
    if (!['KWH','KVAH','MWH'].includes(unit)) throw new Error(`Tariff period ${i + 1} has unsupported billing unit.`);
    const applicableDays = p.applicableDays == null || p.applicableDays === '' ? undefined : p.applicableDays;
    if (applicableDays !== undefined && (!Array.isArray(applicableDays) || applicableDays.some((d: unknown) => !['MON','TUE','WED','THU','FRI','SAT','SUN'].includes(String(d).toUpperCase())))) throw new Error(`Tariff period ${i + 1} contains an invalid weekday.`);
    return { periodName: p.periodName.trim(), startTime: p.startTime, endTime: p.endTime, pricePerKwh: adjustmentType === 'PERCENTAGE' ? signedNumeric(p.pricePerKwh, `Tariff period ${i + 1} percentage adjustment`) : numeric(p.pricePerKwh, `Tariff period ${i + 1} absolute rate`), dayType: p.dayType || 'ALL', adjustmentType, energyUnit: unit, applicableDaysJson: applicableDays, season: p.season || null, effectiveFrom: p.effectiveFrom ? effectiveDate(p.effectiveFrom, timezone) : null, effectiveTo: p.effectiveTo ? effectiveDate(p.effectiveTo, timezone, true) : null };
  });
  for (const day of ['WEEKDAY', 'WEEKEND']) {
    const occupied = new Set<number>();
    for (const period of periods.filter(p => p.dayType === 'ALL' || p.dayType === day)) {
      const start = period.startTime.split(':').map(Number); const end = period.endTime === '24:00' ? [24, 0] : period.endTime.split(':').map(Number);
      const startMinute = start[0] * 60 + start[1]; const endMinute = end[0] * 60 + end[1];
      for (let minute = startMinute; minute < endMinute; minute++) { if (occupied.has(minute)) throw new Error(`Tariff periods overlap for ${day.toLowerCase()} hours.`); occupied.add(minute); }
      if (startMinute > endMinute) for (let minute = startMinute; minute < 1440; minute++) { if (occupied.has(minute)) throw new Error(`Tariff periods overlap for ${day.toLowerCase()} hours.`); occupied.add(minute); }
      if (startMinute > endMinute) for (let minute = 0; minute < endMinute; minute++) { if (occupied.has(minute)) throw new Error(`Tariff periods overlap for ${day.toLowerCase()} hours.`); occupied.add(minute); }
    }
  }
  return periods;
}
function slabsFrom(input: any, energyUnit = 'KWH', billingCycle?: string, timezone = 'UTC') {
  if (!Array.isArray(input)) throw new Error('Tariff slabs must be an array.');
  const slabs = input.map((slab, i) => ({ lowerKwh: numeric(slab.lowerKwh, `Tariff slab ${i + 1} lower bound`), upperKwh: slab.upperKwh == null || slab.upperKwh === '' ? null : numeric(slab.upperKwh, `Tariff slab ${i + 1} upper bound`), pricePerKwh: numeric(slab.pricePerKwh, `Tariff slab ${i + 1} rate`), energyUnit: slab.energyUnit || energyUnit, billingCycle: slab.billingCycle || billingCycle || null, progressive: slab.progressive !== false, effectiveFrom: slab.effectiveFrom ? effectiveDate(slab.effectiveFrom, timezone) : null, effectiveTo: slab.effectiveTo ? effectiveDate(slab.effectiveTo, timezone, true) : null })).sort((a, b) => a.lowerKwh - b.lowerKwh);
  if (slabs.some(s => !['KWH','KVAH','MWH'].includes(s.energyUnit))) throw new Error('Tariff slab billing unit must be KWH, KVAH or MWH.');
  if (slabs.length && slabs[0].lowerKwh !== 0) throw new Error('The first tariff slab must start at 0 kWh.');
  slabs.forEach((slab, i) => { if (slab.upperKwh !== null && slab.upperKwh <= slab.lowerKwh) throw new Error(`Tariff slab ${i + 1} must have an upper bound greater than its lower bound.`); const next = slabs[i + 1]; if (next && (slab.upperKwh === null || slab.upperKwh !== next.lowerKwh)) throw new Error('Tariff slabs must be contiguous and non-overlapping.'); if (!next && i < slabs.length - 1) throw new Error('Only the last tariff slab may be unbounded.'); });
  return slabs;
}
async function ensureNoEffectiveOverlap(organizationId: string, from: Date, to: Date | null, excludeId?: string, database: any = prisma, scope: { providerName?: string | null; consumerCategory?: string | null; connectionScope?: string | null } = {}) {
  const existing = await database.electricityTariff.findMany({ where: { organizationId, status: 'ACTIVE', providerName: scope.providerName || null, consumerCategory: scope.consumerCategory || null, connectionScope: scope.connectionScope || 'DEFAULT', ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true, tariffName: true, effectiveFrom: true, effectiveTo: true } });
  if (existing.some(t => from <= (t.effectiveTo || new Date(8640000000000000)) && (to || new Date(8640000000000000)) >= t.effectiveFrom)) throw new Error('This effective date range overlaps an active tariff for the same provider, category and connection scope.');
}
function componentsFrom(input: unknown, timezone: string) {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error('Tariff components must be an array.');
  const types = ['PERCENTAGE','INR_PER_KWH','INR_PER_KVAH','INR_PER_KW','INR_PER_KVA','FLAT_PER_CYCLE'];
  const bases = ['ENERGY_CHARGES','FIXED_CHARGES','DEMAND_CHARGES','ELIGIBLE_TOTAL','EXPLICIT_BASE'];
  return input.map((c: any, i) => {
    if (!String(c.name || '').trim() || !types.includes(c.calculationType) || !bases.includes(c.calculationBasis)) throw new Error(`Tariff component ${i + 1} needs a name and supported calculation type and basis.`);
    const from = c.effectiveFrom ? effectiveDate(c.effectiveFrom, timezone) : null;
    const to = c.effectiveTo ? effectiveDate(c.effectiveTo, timezone, true) : null;
    if (from && to && to < from) throw new Error(`Tariff component ${i + 1} has an invalid effective period.`);
    return { name: String(c.name).trim(), calculationType: c.calculationType, calculationBasis: c.calculationBasis, rate: numeric(c.rate, `Tariff component ${i + 1} rate`), explicitBaseAmount: c.explicitBaseAmount == null || c.explicitBaseAmount === '' ? null : numeric(c.explicitBaseAmount, `Tariff component ${i + 1} explicit base`), energyUnit: c.energyUnit || null, billingFrequency: c.billingFrequency || null, effectiveFrom: from, effectiveTo: to, mandatory: c.mandatory === true, classification: String(c.classification || 'SURCHARGE'), includeInEstimatedTotal: c.includeInEstimatedTotal === true, sourceReference: c.sourceReference || null, notes: c.notes || null };
  });
}
const canEditOrg = (req: Request, organizationId: string) => req.user?.role === 'SUPER_ADMIN' || req.user?.organizationId === organizationId;
const timezoneValid = (value: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); return true; } catch { return false; } };
export function effectiveDate(value: unknown, timezone: string, endOfDay = false) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number); const parsedDay = new Date(Date.UTC(year, month - 1, day));
    if (parsedDay.toISOString().slice(0, 10) !== value) throw new Error('Tariff effective date is invalid.');
    if (endOfDay) parsedDay.setUTCDate(parsedDay.getUTCDate() + 1);
    const localMidnight = parseTimestamp(`${parsedDay.toISOString().slice(0, 10)} 00:00`, timezone);
    return endOfDay ? new Date(localMidnight.getTime() - 1) : localMidnight;
  }
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new Error('Tariff effective timestamp is invalid.');
  return date;
}

export const createTariff = async (req: Request, res: Response) => {
  try {
    if (!canEditOrg(req, req.params.id)) return res.status(403).json({ error: 'Organization scope mismatch.' });
    const b = req.body;
    if (!b.tariffName || !['FLAT', 'TIME_OF_USE', 'TIERED', 'DEMAND_PEAK'].includes(b.tariffType)) return res.status(400).json({ error: 'Tariff name and supported tariff type are required.' });
    const status = b.status === undefined ? 'ACTIVE' : String(b.status).toUpperCase();
    if (!['DRAFT','ACTIVE'].includes(status)) throw new Error('Tariff status must be DRAFT or ACTIVE.');
    const pricePerKwh = b.pricePerKwh === undefined || b.pricePerKwh === null || b.pricePerKwh === '' ? null : numeric(b.pricePerKwh, 'Tariff price');
    const energyUnit = b.energyUnit || 'KWH';
    if (!['KWH','KVAH','MWH'].includes(energyUnit)) throw new Error('Energy billing unit must be KWH, KVAH or MWH.');
    const organization = await prisma.organization.findUnique({ where: { id: req.params.id }, select: { currency: true, timezone: true } });
    const tariffTimezone = b.timezone || organization?.timezone || 'UTC';
    const periods = b.periods === undefined ? [] : periodsFrom(b.periods, energyUnit, tariffTimezone);
    const slabs = b.slabs === undefined ? [] : slabsFrom(b.slabs, energyUnit, b.billingCycle, tariffTimezone);
    const components = componentsFrom(b.components, tariffTimezone);
    const connectionScope = String(b.connectionScope || 'DEFAULT').trim();
    const demandChargeBasis = b.demandChargeBasis || null;
    const fixedChargeBasis = b.fixedChargeBasis || null;
    if (demandChargeBasis && !['PER_KW_MONTH','PER_KVA_MONTH','PER_BILLING_KW','PER_BILLING_KVA'].includes(demandChargeBasis)) throw new Error('Unsupported demand-charge basis.');
    if (fixedChargeBasis && !['FLAT_PER_CYCLE','PER_KW_MONTH','PER_KVA_MONTH'].includes(fixedChargeBasis)) throw new Error('Unsupported fixed-charge basis.');
    if (status === 'ACTIVE' && b.tariffType === 'TIME_OF_USE' && !periods.length) throw new Error('Time-of-use tariffs need at least one explicit price period.');
    if (status === 'ACTIVE' && b.tariffType === 'TIERED' && !slabs.length) throw new Error('Tiered tariffs need explicit, contiguous consumption slabs.');
    const effectiveFrom = b.effectiveFrom ? effectiveDate(b.effectiveFrom, tariffTimezone) : null;
    const effectiveTo = b.effectiveTo ? effectiveDate(b.effectiveTo, tariffTimezone, true) : null;
    const demandWindowMinutes = b.demandWindowMinutes === undefined ? 60 : Number(b.demandWindowMinutes);
    if ((effectiveTo && (!effectiveFrom || effectiveTo <= effectiveFrom)) || (status === 'ACTIVE' && !effectiveFrom)) return res.status(400).json({ error: 'Tariff effective date range is invalid or incomplete.' });
    if (![15, 30, 60].includes(demandWindowMinutes)) return res.status(400).json({ error: 'Demand window must be 15, 30 or 60 minutes.' });
    if (status === 'ACTIVE' && (!b.tariffName || !b.providerName || !b.consumerCategory || !(b.currency || organization?.currency) || !b.billingCycle || !b.timezone || (b.tariffType !== 'TIERED' && pricePerKwh === null) || !b.effectiveFrom)) throw new Error('An active tariff requires its name, provider, consumer category, currency, billing cycle, timezone, applicable rate structure and explicit effective start date.');
    if (b.currency !== undefined && !/^[A-Z]{3}$/.test(String(b.currency))) throw new Error('Currency must be a three-letter uppercase code.');
    if (b.timezone !== undefined && !timezoneValid(String(b.timezone))) throw new Error('Tariff timezone must be a valid IANA timezone.');
    if (b.electricityDutyPercent != null && b.electricityDutyPercent !== '' && Number(b.electricityDutyPercent) > 100) throw new Error('Electricity duty must be between 0 and 100 percent.');
    if (b.powerFactorThreshold != null && b.powerFactorThreshold !== '' && (!Number.isFinite(Number(b.powerFactorThreshold)) || Number(b.powerFactorThreshold) < 0 || Number(b.powerFactorThreshold) > 1)) throw new Error('Power-factor threshold must be between 0 and 1.');
    const tariff = await prisma.$transaction(async (tx: any) => {
      if (status === 'ACTIVE' && effectiveFrom) await ensureNoEffectiveOverlap(req.params.id, effectiveFrom, effectiveTo, undefined, tx, { providerName: b.providerName || null, consumerCategory: b.consumerCategory || null, connectionScope });
      return tx.electricityTariff.create({ data: { organizationId: req.params.id,
      tariffName: String(b.tariffName).trim(), tariffType: b.tariffType, pricePerKwh, effectiveFrom,
      energyUnit, connectionScope, demandChargeBasis, demandBillingFrequency: b.demandBillingFrequency || null, fixedChargeBasis, fixedBillingFrequency: b.fixedBillingFrequency || null, slabCalculation: b.slabCalculation === 'NON_PROGRESSIVE' ? 'NON_PROGRESSIVE' : 'PROGRESSIVE',
      contractedDemandKw: b.contractedDemandKw == null || b.contractedDemandKw === '' ? null : numeric(b.contractedDemandKw, 'Contracted demand kW'), contractedDemandKva: b.contractedDemandKva == null || b.contractedDemandKva === '' ? null : numeric(b.contractedDemandKva, 'Contracted demand kVA'), minimumBillingDemand: b.minimumBillingDemand == null || b.minimumBillingDemand === '' ? null : numeric(b.minimumBillingDemand, 'Minimum billing demand'), minimumBillingDemandUnit: b.minimumBillingDemandUnit || null,
      demandChargeRate: b.demandChargeRate == null || b.demandChargeRate === '' ? null : numeric(b.demandChargeRate, 'Demand charge rate'),
      providerName: b.providerName ? String(b.providerName).trim() : null, consumerCategory: b.consumerCategory ? String(b.consumerCategory).trim() : null, currency: b.currency || organization?.currency || null, billingCycle: b.billingCycle ? String(b.billingCycle).trim() : null, timezone: tariffTimezone,
      electricityDutyPercent: b.electricityDutyPercent == null || b.electricityDutyPercent === '' ? null : numeric(b.electricityDutyPercent, 'Electricity duty'), fuelAdjustmentPerKwh: b.fuelAdjustmentPerKwh == null || b.fuelAdjustmentPerKwh === '' ? null : numeric(b.fuelAdjustmentPerKwh, 'Fuel adjustment'), surchargePerKwh: b.surchargePerKwh == null || b.surchargePerKwh === '' ? null : numeric(b.surchargePerKwh, 'Surcharge'), sanctionedDemandKw: b.sanctionedDemandKw == null || b.sanctionedDemandKw === '' ? null : numeric(b.sanctionedDemandKw, 'Sanctioned demand'), powerFactorThreshold: b.powerFactorThreshold == null || b.powerFactorThreshold === '' ? null : Number(b.powerFactorThreshold), powerFactorAdjustmentPerKwh: b.powerFactorAdjustmentPerKwh == null || b.powerFactorAdjustmentPerKwh === '' ? null : signedNumeric(b.powerFactorAdjustmentPerKwh, 'Power-factor adjustment'), status,
      effectiveTo,
      allowGridExport: b.allowGridExport === true,
      exportPricePerKwh: b.allowGridExport ? numeric(b.exportPricePerKwh, 'Export compensation') : null,
      demandChargePerKw: b.demandChargePerKw == null ? null : numeric(b.demandChargePerKw, 'Demand charge'),
      demandWindowMinutes,
      fixedCharge: b.fixedCharge === undefined || b.fixedCharge === null || b.fixedCharge === '' ? null : numeric(b.fixedCharge, 'Fixed charge'),
      carbonEmissionKgPerKwh: b.carbonEmissionKgPerKwh == null ? null : numeric(b.carbonEmissionKgPerKwh, 'Emissions factor'),
      periods: { create: periods }, slabs: { create: slabs }, ...(components ? { components: { create: components } } : {}) }, include: { periods: true, slabs: true, components: true } });
    }, { isolationLevel: 'Serializable' });
    return res.status(201).json({ tariff });
  } catch (error: any) { return res.status(400).json({ error: error.message || 'Tariff could not be created.' }); }
};

export const updateTariff = async (req: Request, res: Response) => {
  try {
    const organizationId = req.params.id;
    if (!canEditOrg(req, organizationId)) return res.status(403).json({ error: 'Organization scope mismatch.' });
    const current = await prisma.electricityTariff.findFirst({ where: { id: req.params.tariffId, organizationId } });
    if (!current) return res.status(404).json({ error: 'Tariff not found in this organization.' });
    const b = req.body;
    if (current.status === 'ACTIVE') {
      const immutable = ['tariffName','tariffType','pricePerKwh','energyUnit','providerName','consumerCategory','currency','billingCycle','timezone','status','periods','slabs','components','fixedCharge','fixedChargeBasis','demandChargeRate','demandChargePerKw','demandChargeBasis','electricityDutyPercent','fuelAdjustmentPerKwh','surchargePerKwh','powerFactorAdjustmentPerKwh','sanctionedDemandKw','contractedDemandKw','contractedDemandKva','connectionScope'];
      if (immutable.some(key => Object.prototype.hasOwnProperty.call(b, key))) return res.status(409).json({ error: 'Active tariff versions are immutable. Close the version date if needed, then create a new version so historical rates remain intact.' });
      if (Object.prototype.hasOwnProperty.call(b, 'effectiveTo')) {
        const proposedTo = b.effectiveTo ? effectiveDate(b.effectiveTo, current.timezone || 'UTC', true) : null;
        if (!proposedTo || (current.effectiveTo && proposedTo > current.effectiveTo)) return res.status(409).json({ error: 'An active tariff version can only be closed or shortened, not reopened or extended.' });
      }
    }
    const data: any = {};
    if (b.tariffName !== undefined) data.tariffName = String(b.tariffName).trim();
    if (b.tariffType !== undefined) {
      if (!['FLAT', 'TIME_OF_USE', 'TIERED', 'DEMAND_PEAK'].includes(b.tariffType)) throw new Error('Unsupported tariff type.');
      data.tariffType = b.tariffType;
    }
    if (b.pricePerKwh !== undefined) data.pricePerKwh = b.pricePerKwh === null || b.pricePerKwh === '' ? null : numeric(b.pricePerKwh, 'Tariff price');
    if (b.allowGridExport !== undefined) {
      if (typeof b.allowGridExport !== 'boolean') throw new Error('Grid-export permission must be boolean.');
      data.allowGridExport = b.allowGridExport;
    }
    if (b.exportPricePerKwh !== undefined) data.exportPricePerKwh = numeric(b.exportPricePerKwh, 'Export compensation', true);
    if ((data.allowGridExport ?? current.allowGridExport) && (data.exportPricePerKwh ?? current.exportPricePerKwh) === null) throw new Error('Enabled grid export requires an explicit export compensation rate.');
    if (b.demandChargePerKw !== undefined) data.demandChargePerKw = numeric(b.demandChargePerKw, 'Demand charge', true);
    if (b.demandChargeRate !== undefined) data.demandChargeRate = numeric(b.demandChargeRate, 'Demand charge rate', true);
    if (b.demandWindowMinutes !== undefined) {
      const window = Number(b.demandWindowMinutes);
      if (![15, 30, 60].includes(window)) throw new Error('Demand window must be 15, 30 or 60 minutes.');
      data.demandWindowMinutes = window;
    }
    if (b.fixedCharge !== undefined) data.fixedCharge = b.fixedCharge === null || b.fixedCharge === '' ? null : numeric(b.fixedCharge, 'Fixed charge');
    if (b.carbonEmissionKgPerKwh !== undefined) data.carbonEmissionKgPerKwh = numeric(b.carbonEmissionKgPerKwh, 'Emissions factor', true);
    for (const key of ['providerName','consumerCategory','billingCycle','timezone']) if (b[key] !== undefined) data[key] = b[key] ? String(b[key]).trim() : null;
    if (data.timezone && !timezoneValid(data.timezone)) throw new Error('Tariff timezone must be a valid IANA timezone.');
    const organizationTimezone = current.timezone ? null : await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true } });
    const effectiveTimezone = data.timezone || current.timezone || organizationTimezone?.timezone || 'UTC';
    if (b.effectiveFrom !== undefined) data.effectiveFrom = effectiveDate(b.effectiveFrom, effectiveTimezone);
    if (b.effectiveTo !== undefined) data.effectiveTo = b.effectiveTo ? effectiveDate(b.effectiveTo, effectiveTimezone, true) : null;
    if (b.currency !== undefined) { if (!/^[A-Z]{3}$/.test(String(b.currency))) throw new Error('Currency must be a three-letter uppercase code.'); data.currency = String(b.currency); }
    if (b.electricityDutyPercent !== undefined && b.electricityDutyPercent !== null && b.electricityDutyPercent !== '' && Number(b.electricityDutyPercent) > 100) throw new Error('Electricity duty must be between 0 and 100 percent.');
    for (const [key, label] of [['electricityDutyPercent','Electricity duty'],['fuelAdjustmentPerKwh','Fuel adjustment'],['surchargePerKwh','Surcharge'],['sanctionedDemandKw','Sanctioned demand']] as const) if (b[key] !== undefined) data[key] = b[key] === null || b[key] === '' ? null : numeric(b[key], label);
    if (b.powerFactorAdjustmentPerKwh !== undefined) data.powerFactorAdjustmentPerKwh = b.powerFactorAdjustmentPerKwh === null || b.powerFactorAdjustmentPerKwh === '' ? null : signedNumeric(b.powerFactorAdjustmentPerKwh, 'Power-factor adjustment');
    if (b.powerFactorThreshold !== undefined) { const value = b.powerFactorThreshold === null || b.powerFactorThreshold === '' ? null : Number(b.powerFactorThreshold); if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) throw new Error('Power-factor threshold must be between 0 and 1.'); data.powerFactorThreshold = value; }
    if (b.status !== undefined) { if (!['DRAFT','ACTIVE'].includes(String(b.status).toUpperCase())) throw new Error('Tariff status must be DRAFT or ACTIVE.'); data.status = String(b.status).toUpperCase(); }
    const nextFrom: Date | null = data.effectiveFrom === undefined ? current.effectiveFrom : data.effectiveFrom; const nextTo = data.effectiveTo === undefined ? current.effectiveTo : data.effectiveTo;
    if (nextTo && (!nextFrom || nextTo <= nextFrom)) throw new Error('Effective-to must be after effective-from.');
    if ((data.status || current.status) === 'ACTIVE' && (!(data.tariffName ?? current.tariffName) || !(data.providerName ?? current.providerName) || !(data.consumerCategory ?? current.consumerCategory) || !(data.currency ?? current.currency) || !(data.billingCycle ?? current.billingCycle) || !(data.timezone ?? current.timezone) || ((data.tariffType || current.tariffType) !== 'TIERED' && !(data.pricePerKwh === undefined ? Number.isFinite(current.pricePerKwh) : Number.isFinite(data.pricePerKwh))) || !nextFrom)) throw new Error('An active tariff requires its name, provider, consumer category, currency, billing cycle, timezone, applicable rate structure and effective start date.');
    const nextUnit = b.energyUnit || current.energyUnit || 'KWH';
    if (!['KWH','KVAH','MWH'].includes(nextUnit)) throw new Error('Energy billing unit must be KWH, KVAH or MWH.');
    if (b.energyUnit !== undefined) data.energyUnit = nextUnit;
    if (b.connectionScope !== undefined) data.connectionScope = String(b.connectionScope || 'DEFAULT').trim();
    if (b.demandChargeBasis !== undefined) data.demandChargeBasis = b.demandChargeBasis || null;
    if (b.demandBillingFrequency !== undefined) data.demandBillingFrequency = b.demandBillingFrequency || null;
    if (b.fixedChargeBasis !== undefined) data.fixedChargeBasis = b.fixedChargeBasis || null;
    if (b.fixedBillingFrequency !== undefined) data.fixedBillingFrequency = b.fixedBillingFrequency || null;
    if (b.slabCalculation !== undefined) { if (!['PROGRESSIVE','NON_PROGRESSIVE'].includes(b.slabCalculation)) throw new Error('Slab calculation must be progressive or non-progressive.'); data.slabCalculation = b.slabCalculation; }
    for (const [key,label] of [['contractedDemandKw','Contracted demand kW'],['contractedDemandKva','Contracted demand kVA'],['minimumBillingDemand','Minimum billing demand']] as const) if (b[key] !== undefined) data[key] = b[key] === null || b[key] === '' ? null : numeric(b[key], label);
    if (b.minimumBillingDemandUnit !== undefined) data.minimumBillingDemandUnit = b.minimumBillingDemandUnit || null;
    const periods = b.periods === undefined ? undefined : periodsFrom(b.periods, nextUnit, data.timezone || current.timezone || 'UTC');
    const slabs = b.slabs === undefined ? undefined : slabsFrom(b.slabs, nextUnit, b.billingCycle ?? current.billingCycle, data.timezone || current.timezone || 'UTC');
    const components = componentsFrom(b.components, data.timezone || current.timezone || 'UTC');
    if ((data.status || current.status) === 'ACTIVE' && (data.tariffType || current.tariffType) === 'TIME_OF_USE' && !(periods ?? await prisma.tariffPeriod.findMany({ where: { tariffId: current.id } })).length) throw new Error('Time-of-use tariffs need at least one explicit price period.');
    if ((data.status || current.status) === 'ACTIVE' && (data.tariffType || current.tariffType) === 'TIERED' && !(slabs ?? await prisma.tariffSlab.findMany({ where: { tariffId: current.id } })).length) throw new Error('Tiered tariffs need explicit, contiguous consumption slabs.');
    const tariff = await prisma.$transaction(async tx => {
      if ((data.status || current.status) === 'ACTIVE' && nextFrom) await ensureNoEffectiveOverlap(organizationId, nextFrom, nextTo, current.id, tx, { providerName: data.providerName ?? current.providerName, consumerCategory: data.consumerCategory ?? current.consumerCategory, connectionScope: data.connectionScope ?? current.connectionScope });
      if (periods) await tx.tariffPeriod.deleteMany({ where: { tariffId: current.id } });
      if (slabs) await tx.tariffSlab.deleteMany({ where: { tariffId: current.id } });
      if (components) await tx.tariffComponent.deleteMany({ where: { tariffId: current.id } });
      return tx.electricityTariff.update({ where: { id: current.id }, data: { ...data, ...(periods ? { periods: { create: periods } } : {}), ...(slabs ? { slabs: { create: slabs } } : {}), ...(components ? { components: { create: components } } : {}) }, include: { periods: true, slabs: true, components: true } });
    }, { isolationLevel: 'Serializable' });
    return res.json({ tariff });
  } catch (error: any) { return res.status(400).json({ error: error.message || 'Tariff could not be updated.' }); }
};
