export type BillingUnit = 'KWH' | 'KVAH' | 'MWH';
export type BillBasis = 'ENERGY_CHARGES' | 'FIXED_CHARGES' | 'DEMAND_CHARGES' | 'ELIGIBLE_TOTAL' | 'EXPLICIT_BASE';
export type Calculation = { status: 'CALCULATED' | 'UNSUPPORTED' | 'UNPRICED'; amount: number | null; reason?: string };

export function localDateToUtc(date: string, timezone: string): Date {
  const [year, month, day] = date.split('-').map(Number); const target = Date.UTC(year, month - 1, day); let candidate = target;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(candidate)).map(p => [p.type, p.value]));
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)); candidate += target - represented;
  }
  return new Date(candidate);
}
export function localMonthBounds(month: string, timezone: string) {
  const [year, monthNumber] = month.split('-').map(Number); const nextDate = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const from = localDateToUtc(`${month}-01`, timezone); const next = localDateToUtc(nextDate, timezone);
  return { from, to: new Date(next.getTime() - 1) };
}

export function calculateEnergyCharge(energy: number, readingUnit: BillingUnit, tariff: { energyUnit: BillingUnit; price: number }) : Calculation {
  if (!Number.isFinite(energy) || energy < 0 || !Number.isFinite(tariff.price) || tariff.price < 0) return { status: 'UNPRICED', amount: null, reason: 'Energy or tariff rate is invalid.' };
  if (readingUnit !== tariff.energyUnit) return { status: 'UNSUPPORTED', amount: null, reason: `Meter energy is ${readingUnit}; tariff bills in ${tariff.energyUnit}. No conversion is assumed.` };
  return { status: 'CALCULATED', amount: energy * tariff.price };
}

export type Slab = { lower: number; upper: number | null; rate: number };
export function calculateSlabCharge(energy: number, slabs: Slab[], method: 'PROGRESSIVE' | 'NON_PROGRESSIVE'): Calculation {
  if (!Number.isFinite(energy) || energy < 0 || !slabs.length) return { status: 'UNPRICED', amount: null, reason: 'Consumption or slab schedule is missing.' };
  const ordered = [...slabs].sort((a,b) => a.lower-b.lower);
  if (ordered[0].lower !== 0 || ordered.some((s,i) => s.upper !== null && s.upper <= s.lower || !Number.isFinite(s.rate) || s.rate < 0 || (i < ordered.length-1 && s.upper !== ordered[i+1].lower) || (i < ordered.length-1 && s.upper === null))) return { status: 'UNPRICED', amount: null, reason: 'Slabs must be contiguous, non-overlapping, and start at zero.' };
  if (ordered.at(-1)?.upper !== null && energy > Number(ordered.at(-1)?.upper)) return { status: 'UNPRICED', amount: null, reason: 'Consumption exceeds the bounded slab schedule.' };
  if (method === 'NON_PROGRESSIVE') {
    const slab = ordered.find(s => energy >= s.lower && (s.upper === null || energy <= s.upper));
    return slab ? { status: 'CALCULATED', amount: energy * slab.rate } : { status: 'UNPRICED', amount: null, reason: 'No slab covers this consumption.' };
  }
  let amount = 0;
  for (const slab of ordered) { const used = Math.max(0, Math.min(energy, slab.upper ?? energy) - slab.lower); amount += used * slab.rate; }
  return { status: 'CALCULATED', amount };
}

export function calculateBillComponent(component: { calculationType: string; calculationBasis: BillBasis; rate: number; energyUnit?: BillingUnit | null }, bases: Partial<Record<BillBasis, number>> & { kwh?: number; kvah?: number; kw?: number; kva?: number; billingCycles?: number }): Calculation {
  const basis = bases[component.calculationBasis];
  if (component.calculationType === 'PERCENTAGE') return typeof basis === 'number' ? { status: 'CALCULATED', amount: basis * component.rate / 100 } : { status: 'UNPRICED', amount: null, reason: `Missing ${component.calculationBasis} base.` };
  if (component.calculationType === 'INR_PER_KWH' || component.calculationType === 'INR_PER_KVAH') {
    const unit = component.calculationType === 'INR_PER_KWH' ? 'kwh' : 'kvah'; const qty = bases[unit];
    if (component.energyUnit && component.energyUnit !== (unit === 'kwh' ? 'KWH' : 'KVAH')) return { status: 'UNSUPPORTED', amount: null, reason: 'Component unit does not match its quantity basis.' };
    return typeof qty === 'number' ? { status: 'CALCULATED', amount: qty * component.rate } : { status: 'UNPRICED', amount: null, reason: `Missing ${unit.toUpperCase()} quantity.` };
  }
  if (component.calculationType === 'INR_PER_KW' || component.calculationType === 'INR_PER_KVA') {
    const qty = bases[component.calculationType === 'INR_PER_KW' ? 'kw' : 'kva'];
    return typeof qty === 'number' ? { status: 'CALCULATED', amount: qty * component.rate } : { status: 'UNPRICED', amount: null, reason: 'Matching kW or kVA demand measurement is unavailable.' };
  }
  if (component.calculationType === 'FLAT_PER_CYCLE') return typeof bases.billingCycles === 'number' ? { status: 'CALCULATED', amount: bases.billingCycles * component.rate } : { status: 'UNPRICED', amount: null, reason: 'Billing cycle count is unavailable.' };
  return { status: 'UNSUPPORTED', amount: null, reason: 'Unsupported bill component calculation type.' };
}

export function calculateDemandCharge(rate: number, basis: string, demand: { billingKw?: number; billingKva?: number; contractedKw?: number; contractedKva?: number; sanctionedKw?: number; sanctionedKva?: number }): Calculation {
  const key = basis === 'PER_KW_MONTH' ? (demand.contractedKw ?? demand.sanctionedKw) : basis === 'PER_KVA_MONTH' ? (demand.contractedKva ?? demand.sanctionedKva) : basis === 'PER_BILLING_KW' ? demand.billingKw : basis === 'PER_BILLING_KVA' ? demand.billingKva : undefined;
  if (typeof key !== 'number') return { status: 'UNPRICED', amount: null, reason: 'The explicitly required demand basis is unavailable; kWh is not converted to demand.' };
  return { status: 'CALCULATED', amount: key * rate };
}

export function selectEffectiveTariff<T extends { id: string; organizationId: string; providerName?: string | null; consumerCategory?: string | null; connectionScope?: string | null; status: string; effectiveFrom: Date | null; effectiveTo?: Date | null }>(tariffs: T[], organizationId: string, at: Date, scope: { providerName?: string | null; consumerCategory?: string | null; connectionScope?: string | null }): T | null {
  const matches = tariffs.filter(t => t.organizationId === organizationId && t.status === 'ACTIVE' && (t.providerName || null) === (scope.providerName || null) && (t.consumerCategory || null) === (scope.consumerCategory || null) && (t.connectionScope || 'DEFAULT') === (scope.connectionScope || 'DEFAULT') && t.effectiveFrom && at >= t.effectiveFrom && (!t.effectiveTo || at <= t.effectiveTo));
  return matches.length === 1 ? matches[0] : null;
}

export function hasEffectiveOverlap(ranges: Array<{ from: Date; to: Date | null }>, from: Date, to: Date | null): boolean {
  const end = to?.getTime() ?? Number.POSITIVE_INFINITY;
  return ranges.some(x => from.getTime() <= (x.to?.getTime() ?? Number.POSITIVE_INFINITY) && end >= x.from.getTime());
}

export function optimizerTariffSupport(tariff: { status: string; tariffType: string; energyUnit?: string; price: number | null; periods?: Array<{ adjustmentType?: string; energyUnit?: string; season?: string | null }>; hasDemandCharges?: boolean; hasFixedCharges?: boolean; hasEstimatedComponents?: boolean }): { supported: boolean; reason?: string } {
  if (tariff.status !== 'ACTIVE') return { supported: false, reason: 'Draft tariffs cannot drive optimization.' };
  if (!['FLAT','TIME_OF_USE'].includes(tariff.tariffType) || tariff.energyUnit && tariff.energyUnit !== 'KWH' || tariff.price === null) return { supported: false, reason: 'Optimizer supports only configured flat or time-of-use kWh rates.' };
  if (tariff.periods?.some(p => p.season || (p.energyUnit || 'KWH') !== 'KWH' || !['ABSOLUTE','PERCENTAGE'].includes(p.adjustmentType || 'ABSOLUTE'))) return { supported: false, reason: 'One or more time-of-use periods are not supported.' };
  if (tariff.hasDemandCharges || tariff.hasFixedCharges || tariff.hasEstimatedComponents) return { supported: false, reason: 'Configured non-energy charges are not modeled by the optimizer.' };
  return { supported: true };
}

export type CycleTariff = {
  id: string; tariffName: string; status: string; tariffType: string; energyUnit: BillingUnit; pricePerKwh: number | null;
  slabCalculation?: 'PROGRESSIVE' | 'NON_PROGRESSIVE'; billingCycle?: string | null; currency?: string | null;
  effectiveFrom: Date | null; effectiveTo?: Date | null; timezone?: string | null;
  fixedCharge?: number | null; fixedChargeBasis?: string | null; fixedBillingFrequency?: string | null;
  demandChargeRate?: number | null; demandChargeBasis?: string | null; demandBillingFrequency?: string | null;
  sanctionedDemandKw?: number | null; contractedDemandKw?: number | null; contractedDemandKva?: number | null;
  minimumBillingDemand?: number | null; minimumBillingDemandUnit?: string | null;
  slabs?: Array<{ lowerKwh: number; upperKwh: number | null; pricePerKwh: number; energyUnit?: string; progressive?: boolean; effectiveFrom?: Date | null; effectiveTo?: Date | null }>;
  components?: Array<{ id: string; name: string; calculationType: string; calculationBasis: BillBasis; rate: number; explicitBaseAmount?: number | null; energyUnit?: BillingUnit | null; billingFrequency?: string | null; effectiveFrom?: Date | null; effectiveTo?: Date | null; mandatory: boolean; includeInEstimatedTotal: boolean; classification: string }>;
};
export type CycleInput = {
  periodStart: Date; periodEnd: Date; observedStart: Date | null; observedEnd: Date | null; energyKwh: number;
  estimatedEnergyCharge: number | null; energyChargeReason?: string; actualBillingDemandKw?: number; actualBillingDemandKva?: number;
  actualKvah?: number; actualPowerFactor?: number; fullPeriodRequested: boolean;
  connectionScopeUnambiguous?: boolean;
};

/** Calculates non-interval bill items for one meter and local billing cycle. */
export function calculateCycleCharges(input: CycleInput, tariff: CycleTariff | null) {
  const partial = !input.fullPeriodRequested || !input.observedStart || !input.observedEnd || input.observedStart > input.periodStart || input.observedEnd < input.periodEnd;
  const result = { energyCharge: input.estimatedEnergyCharge, slabCharge: null as number | null, fixedCharge: null as number | null, demandCharge: null as number | null,
    components: [] as Array<{ id: string; name: string; amount: number | null; status: 'CALCULATED'|'UNPRICED'|'UNSUPPORTED'|'EXCLUDED'; included: boolean; reason?: string }>,
    includedTotal: 0, unpriced: [] as Array<{ name: string; reason: string }>, excluded: [] as Array<{ name: string; amount: number | null; reason: string }>, status: 'FULL_ESTIMATE' as 'FULL_ESTIMATE'|'PARTIAL_ESTIMATE'|'UNSUPPORTED'|'UNPRICED', partialPeriod: partial, tariffId: tariff?.id || null, tariffName: tariff?.tariffName || null, currency: tariff?.currency || null };
  if (!tariff || tariff.status !== 'ACTIVE') { result.status = 'UNPRICED'; result.unpriced.push({ name: 'Tariff', reason: 'No single active tariff version applies to this billing period.' }); return result; }
  if (tariff.tariffType === 'TIERED') {
    const unit = tariff.energyUnit || 'KWH';
    if (tariff.billingCycle && !/month/i.test(tariff.billingCycle)) result.unpriced.push({ name: 'Slab energy', reason: `Billing cycle ${tariff.billingCycle} is not supported by the monthly dashboard aggregation.` });
    else if (unit === 'KVAH' && input.actualKvah === undefined) result.unpriced.push({ name: 'Slab energy', reason: 'Tariff bills in kVAh but compatible kVAh readings are unavailable.' });
    else if (unit === 'MWH') result.unpriced.push({ name: 'Slab energy', reason: 'MWh slab boundaries are not yet supported by the stored lowerKwh/upperKwh schema.' });
    else {
      const applicable = (tariff.slabs || []).filter(s => (!s.effectiveFrom || input.periodEnd >= s.effectiveFrom) && (!s.effectiveTo || input.periodStart <= s.effectiveTo));
      if (applicable.some(s => (s.energyUnit || 'KWH') !== unit)) result.unpriced.push({ name: 'Slab energy', reason: 'One or more slab units do not match the tariff billing unit.' });
      const quantity = unit === 'KVAH' ? input.actualKvah! : input.energyKwh;
      const slab = applicable.some(s => (s.energyUnit || 'KWH') !== unit) ? { status: 'UNPRICED' as const, amount: null, reason: 'Slab unit mismatch.' } : calculateSlabCharge(quantity, applicable.map(s => ({ lower: s.lowerKwh, upper: s.upperKwh, rate: s.pricePerKwh })), tariff.slabCalculation || 'PROGRESSIVE');
      if (slab.status === 'CALCULATED') result.slabCharge = slab.amount;
      else result.unpriced.push({ name: 'Slab energy', reason: slab.reason || 'Slab calculation unavailable.' });
    }
    result.energyCharge = null;
  } else if (input.estimatedEnergyCharge === null) result.unpriced.push({ name: 'Energy', reason: input.energyChargeReason || 'Energy intervals are not fully priced.' });
  const monthly = !tariff.billingCycle || /month/i.test(tariff.billingCycle);
  if (tariff.fixedCharge != null && Number(tariff.fixedCharge) > 0) {
    if (!monthly || (tariff.fixedBillingFrequency && !/month/i.test(tariff.fixedBillingFrequency))) result.unpriced.push({ name: 'Fixed charge', reason: `Billing frequency ${tariff.fixedBillingFrequency || tariff.billingCycle} is not supported by the monthly dashboard aggregation.` });
    else if (input.connectionScopeUnambiguous === false) result.unpriced.push({ name: 'Fixed charge', reason: 'Multiple meters are present and no service-connection mapping identifies which meters share this charge.' });
    else if (partial) result.unpriced.push({ name: 'Fixed charge', reason: 'Fixed charge is not estimated from an incomplete billing period.' });
    else if (tariff.fixedChargeBasis === 'FLAT_PER_CYCLE' || !tariff.fixedChargeBasis) result.fixedCharge = Number(tariff.fixedCharge);
    else {
      const unit = tariff.fixedChargeBasis === 'PER_KW_MONTH' ? 'KW' : tariff.fixedChargeBasis === 'PER_KVA_MONTH' ? 'KVA' : null;
      const rawDemand = unit === 'KW' ? (tariff.contractedDemandKw ?? tariff.sanctionedDemandKw) : unit === 'KVA' ? tariff.contractedDemandKva : undefined;
      const demand = rawDemand == null ? undefined : Number(rawDemand);
      if (typeof demand === 'number' && Number.isFinite(demand)) result.fixedCharge = Number(tariff.fixedCharge) * demand;
      else result.unpriced.push({ name: 'Fixed charge', reason: `Configured fixed-charge basis requires verified ${unit || 'demand'}.` });
    }
  }
  if (tariff.demandChargeRate != null || tariff.demandChargeBasis) {
    if (!monthly || (tariff.demandBillingFrequency && !/month/i.test(tariff.demandBillingFrequency))) result.unpriced.push({ name: 'Demand charge', reason: `Billing frequency ${tariff.demandBillingFrequency || tariff.billingCycle} is not supported by the monthly dashboard aggregation.` });
    else if (input.connectionScopeUnambiguous === false) result.unpriced.push({ name: 'Demand charge', reason: 'Multiple meters are present and no billing-connection mapping identifies the demand scope.' });
    else if (partial) result.unpriced.push({ name: 'Demand charge', reason: 'Demand charges are not estimated from an incomplete billing period.' });
    else if (tariff.demandChargeBasis === 'PER_KW_MONTH' || tariff.demandChargeBasis === 'PER_KVA_MONTH') {
      const isKw = tariff.demandChargeBasis === 'PER_KW_MONTH'; const declaredUnit = isKw ? 'KW' : 'KVA';
      const rawDeclared = isKw ? (tariff.contractedDemandKw ?? tariff.sanctionedDemandKw) : tariff.contractedDemandKva;
      const declared = rawDeclared == null ? undefined : Number(rawDeclared);
      const actual = isKw ? input.actualBillingDemandKw : input.actualBillingDemandKva;
      const minimum = tariff.minimumBillingDemandUnit === declaredUnit && tariff.minimumBillingDemand != null ? Number(tariff.minimumBillingDemand) : null;
      const demand = Math.max(actual ?? declared ?? 0, minimum ?? 0);
      if (tariff.demandChargeRate != null && (actual !== undefined || declared !== undefined || minimum !== null)) result.demandCharge = demand * Number(tariff.demandChargeRate);
      else result.unpriced.push({ name: 'Demand charge', reason: `No compatible ${declaredUnit.toLowerCase()} billing demand is available; kWh is not converted to demand.` });
    } else if (tariff.demandChargeBasis === 'PER_BILLING_KW' || tariff.demandChargeBasis === 'PER_BILLING_KVA') {
      const kw = tariff.demandChargeBasis === 'PER_BILLING_KW'; const demand = kw ? input.actualBillingDemandKw : input.actualBillingDemandKva;
      if (tariff.demandChargeRate != null && demand !== undefined) result.demandCharge = demand * Number(tariff.demandChargeRate);
      else result.unpriced.push({ name: 'Demand charge', reason: `Actual billing demand in ${kw ? 'kW' : 'kVA'} is unavailable.` });
    } else result.unpriced.push({ name: 'Demand charge', reason: 'Demand charge basis is missing or unsupported.' });
  }
  const energyBase = result.slabCharge ?? result.energyCharge; const energy = energyBase ?? 0; const fixed = result.fixedCharge; const demand = result.demandCharge;
  for (const c of tariff.components || []) {
    if ((c.effectiveFrom && input.periodEnd < c.effectiveFrom) || (c.effectiveTo && input.periodStart > c.effectiveTo)) continue;
    if ((c.effectiveFrom && c.effectiveFrom > input.periodStart) || (c.effectiveTo && c.effectiveTo < input.periodEnd)) { result.components.push({ id:c.id,name:c.name,amount:null,status:'UNSUPPORTED',included:false,reason:'Component is effective for only part of this billing cycle; proration is not configured.' }); result.unpriced.push({ name:c.name, reason:'Component is effective for only part of this billing cycle; proration is not configured.' }); continue; }
    if (c.billingFrequency && !/month/i.test(c.billingFrequency)) { result.components.push({ id:c.id,name:c.name,amount:null,status:'UNSUPPORTED',included:false,reason:`Billing frequency ${c.billingFrequency} is not supported by monthly aggregation.` }); result.unpriced.push({ name:c.name, reason:`Billing frequency ${c.billingFrequency} is not supported by monthly aggregation.` }); continue; }
    if (input.connectionScopeUnambiguous === false && c.calculationType === 'FLAT_PER_CYCLE') { result.components.push({ id:c.id,name:c.name,amount:null,status:'UNSUPPORTED',included:false,reason:'No service-connection mapping is available for per-cycle charges.' }); result.unpriced.push({ name:c.name, reason:'No service-connection mapping is available for per-cycle charges.' }); continue; }
    const bases: Partial<Record<BillBasis, number>> = {};
    if (energyBase !== null) bases.ENERGY_CHARGES = energy;
    if (fixed !== null) bases.FIXED_CHARGES = fixed;
    if (demand !== null) bases.DEMAND_CHARGES = demand;
    if (c.explicitBaseAmount != null) bases.EXPLICIT_BASE = Number(c.explicitBaseAmount);
    if (energyBase !== null && (tariff.fixedCharge == null || fixed !== null) && ((tariff.demandChargeRate == null && !tariff.demandChargeBasis) || demand !== null)) bases.ELIGIBLE_TOTAL = energy + (fixed || 0) + (demand || 0);
    const charge = calculateBillComponent({ ...c, rate: Number(c.rate) }, { ...bases, kwh: input.energyKwh, kvah: input.actualKvah, kw: input.actualBillingDemandKw ?? (tariff.contractedDemandKw == null ? tariff.sanctionedDemandKw : Number(tariff.contractedDemandKw)), kva: input.actualBillingDemandKva ?? (tariff.contractedDemandKva == null ? undefined : Number(tariff.contractedDemandKva)), billingCycles: partial ? undefined : 1 });
    const included = c.includeInEstimatedTotal && charge.status === 'CALCULATED';
    const componentStatus = charge.status === 'CALCULATED' && !included ? 'EXCLUDED' : charge.status;
    const exclusionReason = componentStatus === 'EXCLUDED' ? 'Component is configured to stay outside the estimated total.' : charge.reason;
    result.components.push({ id:c.id,name:c.name,amount:charge.amount,status:componentStatus,included,reason:exclusionReason });
    if (componentStatus === 'EXCLUDED') result.excluded.push({ name:c.name, amount:charge.amount, reason:exclusionReason! });
    if (charge.status !== 'CALCULATED') result.unpriced.push({ name:c.name, reason:charge.reason || 'Component inputs unavailable.' });
  }
  result.includedTotal = (energyBase ?? 0) + (result.fixedCharge ?? 0) + (result.demandCharge ?? 0) + result.components.filter(c => c.included).reduce((n,c) => n + (c.amount || 0), 0);
  if (result.unpriced.length) result.status = energyBase === null && result.fixedCharge === null && result.demandCharge === null ? 'UNPRICED' : 'PARTIAL_ESTIMATE';
  else if (result.excluded.length) result.status = 'PARTIAL_ESTIMATE';
  else result.status = partial ? 'PARTIAL_ESTIMATE' : 'FULL_ESTIMATE';
  return result;
}

export function compareActualBill(actual: { actualBillAmount: number; currency: string }, estimated: { amount: number; currency?: string | null; status: string } | null) {
  if (!estimated || estimated.status !== 'FULL_ESTIMATE') return { status: 'NOT_COMPARABLE', reason: 'A full estimate for the same billing period is unavailable.', variance: null, variancePercent: null };
  if (actual.currency !== estimated.currency) return { status: 'CURRENCY_MISMATCH', reason: 'Actual and estimated bill currencies differ.', variance: null, variancePercent: null };
  const variance = actual.actualBillAmount - estimated.amount;
  return { status: 'COMPARED', variance: Number(variance.toFixed(2)), variancePercent: estimated.amount === 0 ? null : Number((variance / estimated.amount * 100).toFixed(2)), reason: 'Variance includes any unsupported components or tariff/input differences listed in the estimate warnings.' };
}
