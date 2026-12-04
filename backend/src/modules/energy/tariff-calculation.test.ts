import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateBillComponent, calculateCycleCharges, calculateDemandCharge, calculateEnergyCharge, calculateSlabCharge, compareActualBill, hasEffectiveOverlap, localMonthBounds, optimizerTariffSupport, selectEffectiveTariff } from './tariff-calculation';

test('energy rates require compatible units and never convert kWh to kVAh', () => {
  assert.equal(calculateEnergyCharge(10, 'KWH', { energyUnit: 'KWH', price: 2 }).amount, 20);
  assert.equal(calculateEnergyCharge(10, 'KVAH', { energyUnit: 'KVAH', price: 3 }).amount, 30);
  assert.equal(calculateEnergyCharge(10, 'KWH', { energyUnit: 'KVAH', price: 3 }).status, 'UNSUPPORTED');
  assert.equal(calculateEnergyCharge(10, 'MWH', { energyUnit: 'MWH', price: 4 }).amount, 40);
});

test('progressive and non-progressive slabs calculate differently and reject gaps', () => {
  const slabs = [{ lower: 0, upper: 100, rate: 1 }, { lower: 100, upper: null, rate: 2 }];
  assert.equal(calculateSlabCharge(150, slabs, 'PROGRESSIVE').amount, 200);
  assert.equal(calculateSlabCharge(150, slabs, 'NON_PROGRESSIVE').amount, 300);
  assert.equal(calculateSlabCharge(150, [{ lower: 0, upper: 90, rate: 1 }, { lower: 100, upper: null, rate: 2 }], 'PROGRESSIVE').status, 'UNPRICED');
});

test('percentage components use only the selected basis; missing inputs are unpriced', () => {
  assert.equal(calculateBillComponent({ calculationType: 'PERCENTAGE', calculationBasis: 'ENERGY_CHARGES', rate: 8 }, { ENERGY_CHARGES: 100 }).amount, 8);
  assert.equal(calculateBillComponent({ calculationType: 'PERCENTAGE', calculationBasis: 'EXPLICIT_BASE', rate: 5 }, { EXPLICIT_BASE: 200 }).amount, 10);
  assert.equal(calculateBillComponent({ calculationType: 'PERCENTAGE', calculationBasis: 'DEMAND_CHARGES', rate: 5 }, { ENERGY_CHARGES: 100 }).status, 'UNPRICED');
  assert.equal(calculateBillComponent({ calculationType: 'INR_PER_KVAH', calculationBasis: 'ENERGY_CHARGES', rate: 2, energyUnit: 'KVAH' }, { kvah: 4 }).amount, 8);
  assert.equal(calculateBillComponent({ calculationType: 'FLAT_PER_CYCLE', calculationBasis: 'EXPLICIT_BASE', rate: 10 }, {}).status, 'UNPRICED');
});

test('demand charges distinguish contracted, sanctioned and actual billing demand', () => {
  assert.equal(calculateDemandCharge(10, 'PER_KW_MONTH', { contractedKw: 20, billingKw: 5 }).amount, 200);
  assert.equal(calculateDemandCharge(10, 'PER_BILLING_KW', { contractedKw: 20 }).status, 'UNPRICED');
  assert.equal(calculateDemandCharge(10, 'PER_BILLING_KVA', { billingKva: 8 }).amount, 80);
});

test('effective selection is tenant, scope and date specific; overlapping periods are detectable', () => {
  const tariffs = [{ id:'one', organizationId:'org1', providerName:'P', consumerCategory:'C', connectionScope:'A', status:'ACTIVE', effectiveFrom:new Date('2020-01-01Z'), effectiveTo:new Date('2020-12-31Z') }, { id:'other', organizationId:'org2', providerName:'P', consumerCategory:'C', connectionScope:'A', status:'ACTIVE', effectiveFrom:new Date('2020-01-01Z'), effectiveTo:null }];
  assert.equal(selectEffectiveTariff(tariffs, 'org1', new Date('2020-06-01Z'), { providerName:'P', consumerCategory:'C', connectionScope:'A' })?.id, 'one');
  assert.equal(selectEffectiveTariff(tariffs, 'org1', new Date('2021-06-01Z'), { providerName:'P', consumerCategory:'C', connectionScope:'A' }), null);
  assert.equal(hasEffectiveOverlap([{ from:new Date('2020-01-01Z'), to:new Date('2020-12-31Z') }], new Date('2020-12-01Z'), null), true);
});

test('optimizer rejects draft, kVAh, slab, seasonal and unsupported-charge tariffs', () => {
  const base = { status:'ACTIVE', tariffType:'FLAT', energyUnit:'KWH', price:2 };
  assert.equal(optimizerTariffSupport({ ...base, status:'DRAFT' }).supported, false);
  assert.equal(optimizerTariffSupport({ ...base, energyUnit:'KVAH' }).supported, false);
  assert.equal(optimizerTariffSupport({ ...base, tariffType:'TIERED' }).supported, false);
  assert.equal(optimizerTariffSupport({ ...base, hasDemandCharges:true }).supported, false);
  assert.equal(optimizerTariffSupport({ ...base, tariffType:'TIME_OF_USE', periods:[{ season:'summer' }] }).supported, false);
  assert.equal(optimizerTariffSupport(base).supported, true);
});

const cycleInput = { periodStart:new Date('2024-01-01T00:00:00Z'), periodEnd:new Date('2024-02-01T00:00:00Z'), observedStart:new Date('2024-01-01T00:00:00Z'), observedEnd:new Date('2024-02-01T00:00:00Z'), energyKwh:100, estimatedEnergyCharge:500, fullPeriodRequested:true, connectionScopeUnambiguous:true };
const flatTariff: any = { id:'t1', tariffName:'flat', status:'ACTIVE', tariffType:'FLAT', energyUnit:'KWH', pricePerKwh:5, billingCycle:'Monthly', currency:'INR', effectiveFrom:new Date('2020-01-01Z'), fixedCharge:20, fixedChargeBasis:'FLAT_PER_CYCLE', demandChargeRate:10, demandChargeBasis:'PER_BILLING_KW', components:[] };

test('integrated cycle estimate combines flat energy, fixed and actual demand charges', () => {
  const result = calculateCycleCharges({ ...cycleInput, actualBillingDemandKw:12 }, flatTariff);
  assert.equal(result.energyCharge, 500); assert.equal(result.fixedCharge, 20); assert.equal(result.demandCharge, 120); assert.equal(result.includedTotal, 640);
});

test('integrated cycle estimate applies progressive and non-progressive slabs', () => {
  const tariff = { ...flatTariff, tariffType:'TIERED', fixedCharge:null, demandChargeRate:null, demandChargeBasis:null, slabs:[{ lowerKwh:0, upperKwh:50, pricePerKwh:2 },{ lowerKwh:50, upperKwh:null, pricePerKwh:4 }] };
  assert.equal(calculateCycleCharges({ ...cycleInput, energyKwh:100, estimatedEnergyCharge:null }, { ...tariff, slabCalculation:'PROGRESSIVE' }).slabCharge, 300);
  assert.equal(calculateCycleCharges({ ...cycleInput, energyKwh:100, estimatedEnergyCharge:null }, { ...tariff, slabCalculation:'NON_PROGRESSIVE' }).slabCharge, 400);
});

test('integrated cycle leaves missing billing demand unpriced and uses explicit component bases', () => {
  const result = calculateCycleCharges(cycleInput, { ...flatTariff, components:[
    { id:'e', name:'Duty', calculationType:'PERCENTAGE', calculationBasis:'ENERGY_CHARGES', rate:8, mandatory:true, includeInEstimatedTotal:true, classification:'TAX' },
    { id:'d', name:'Demand levy', calculationType:'PERCENTAGE', calculationBasis:'DEMAND_CHARGES', rate:5, mandatory:false, includeInEstimatedTotal:true, classification:'SURCHARGE' },
  ] });
  assert.equal(result.components[0].amount, 40);
  assert.equal(result.components[1].status, 'UNPRICED');
  assert.equal(result.demandCharge, null);
  assert.ok(result.unpriced.some(x => x.name === 'Demand charge'));
});

test('component effective dates and incomplete billing periods are reported', () => {
  const tariff = { ...flatTariff, fixedCharge:20, components:[{ id:'late',name:'Late duty',calculationType:'PERCENTAGE',calculationBasis:'ENERGY_CHARGES',rate:5,effectiveFrom:new Date('2024-01-15T00:00:00Z'),mandatory:true,includeInEstimatedTotal:true,classification:'TAX' }] };
  const result = calculateCycleCharges({ ...cycleInput, fullPeriodRequested:false }, tariff);
  assert.equal(result.partialPeriod, true); assert.equal(result.fixedCharge, null);
  assert.equal(result.components[0].status, 'UNSUPPORTED');
});

test('kVAh cycle slabs stay unpriced without compatible readings; bill comparison requires a full matching estimate', () => {
  const tariff = { ...flatTariff, tariffType:'TIERED', energyUnit:'KVAH', fixedCharge:null, demandChargeRate:null, demandChargeBasis:null, slabs:[{ lowerKwh:0, upperKwh:null, pricePerKwh:1 }] };
  const result = calculateCycleCharges({ ...cycleInput, estimatedEnergyCharge:null }, tariff);
  assert.equal(result.slabCharge, null); assert.equal(result.status, 'UNPRICED');
  const compatible = calculateCycleCharges({ ...cycleInput, energyKwh:0, actualKvah:40, estimatedEnergyCharge:null }, { ...tariff, fixedCharge:null, demandChargeRate:null, demandChargeBasis:null, slabs:[{ lowerKwh:0, upperKwh:null, pricePerKwh:2, energyUnit:'KVAH' }] });
  assert.equal(compatible.slabCharge, 80);
  assert.equal(compareActualBill({ actualBillAmount:120,currency:'INR' }, { amount:100,currency:'INR',status:'FULL_ESTIMATE' }).variancePercent, 20);
  assert.equal(compareActualBill({ actualBillAmount:120,currency:'INR' }, { amount:100,currency:'INR',status:'PARTIAL_ESTIMATE' }).status, 'NOT_COMPARABLE');
});

test('billing month boundaries follow the configured local timezone', () => {
  const bounds = localMonthBounds('2024-01', 'Asia/Kolkata');
  assert.equal(bounds.from.toISOString(), '2023-12-31T18:30:00.000Z');
  assert.equal(bounds.to.toISOString(), '2024-01-31T18:29:59.999Z');
});
