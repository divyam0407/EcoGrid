import React, { useState, useEffect } from 'react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import {
  Settings as SettingsIcon,
  Building2,
  DollarSign,
  Users,
  Plus,
  Save,
  CheckCircle2,
  Layers,
  MapPin,
  Clock,
  ShieldCheck,
} from 'lucide-react';

const freshTariffEditor = { tariffName: '', tariffType: 'FLAT', status: 'DRAFT', providerName: '', consumerCategory: '', currency: '', billingCycle: '', timezone: '', effectiveFrom: '', effectiveTo: '', pricePerKwh: '', energyUnit: 'KWH', connectionScope: 'DEFAULT', slabCalculation: 'PROGRESSIVE', demandChargeBasis: '', demandBillingFrequency: '', demandChargeRate: '', contractedDemandKw: '', contractedDemandKva: '', minimumBillingDemand: '', minimumBillingDemandUnit: '', fixedChargeBasis: 'FLAT_PER_CYCLE', fixedBillingFrequency: '', demandChargePerKw: '', demandWindowMinutes: 60, sanctionedDemandKw: '', electricityDutyPercent: '', fuelAdjustmentPerKwh: '', surchargePerKwh: '', powerFactorThreshold: '', powerFactorAdjustmentPerKwh: '', allowGridExport: false, exportPricePerKwh: '', fixedCharge: '', carbonEmissionKgPerKwh: '', periods: [] as any[], slabs: [] as any[], components: [] as any[] };
const tariffLocalDate = (value: string | null | undefined, tz: string) => { if (!value) return ''; const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value)).map(p => [p.type, p.value])); return `${parts.year}-${parts.month}-${parts.day}`; };
const tariffDisplayStatus = (tariff: any) => tariff.status === 'DRAFT' ? 'Draft' : new Date(tariff.effectiveFrom) > new Date() ? 'Scheduled' : tariff.effectiveTo && new Date(tariff.effectiveTo) < new Date() ? 'Expired' : 'Active';

export const Settings: React.FC = () => {
  const { user, refreshUser } = useAuth();
  const [activeTab, setActiveTab] = useState<'profile' | 'buildings' | 'tariffs' | 'members' | 'subscription'>('profile');

  // Profile Form
  const [orgName, setOrgName] = useState(user?.organization?.name || 'Organization');
  const [industry, setIndustry] = useState(user?.organization?.industryType || 'HIGHER_EDUCATION');
  const [timezone, setTimezone] = useState(user?.organization?.timezone || 'UTC');
  const [currency, setCurrency] = useState(user?.organization?.currency || 'USD');
  const tariffTimezone = /\bIIIT\s+Delhi\b/i.test(user?.organization?.name || '') ? 'Asia/Kolkata' : (user?.organization?.timezone || 'UTC');

  // Buildings list
  const [buildings, setBuildings] = useState<any[]>([]);
  const [tariffs, setTariffs] = useState<any[]>([]);
  const [newBldgName, setNewBldgName] = useState('');
  const [newBldgType, setNewBldgType] = useState('ACADEMIC');
  const [newBldgArea, setNewBldgArea] = useState('');
  const [newMeterNames, setNewMeterNames] = useState<Record<string, string>>({});
  const [newMeterTypes, setNewMeterTypes] = useState<Record<string, string>>({});
  const [meterMessages, setMeterMessages] = useState<Record<string, string>>({});

  const [saveSuccess, setSaveSuccess] = useState(false);
  const [tariffEditor, setTariffEditor] = useState<any>({ ...freshTariffEditor, currency: user?.organization?.currency || 'INR', timezone: tariffTimezone });
  const [editingTariffId, setEditingTariffId] = useState('');
  const [tariffMessage, setTariffMessage] = useState('');
  const [members, setMembers] = useState<any[]>([]);
  const [invitations, setInvitations] = useState<any[]>([]);
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'VIEWER' });
  const [inviteToken, setInviteToken] = useState('');
  const [memberMessage, setMemberMessage] = useState('');
  const [subscription, setSubscription] = useState<any>(null);
  const [subscriptionMessage, setSubscriptionMessage] = useState('');
  const isOrgAdmin = ['ORG_ADMIN', 'SUPER_ADMIN'].includes(user?.role || '');
  const canManageInfrastructure = ['ORG_ADMIN', 'ENERGY_MANAGER', 'FACILITY_MANAGER', 'SUPER_ADMIN'].includes(user?.role || '');

  useEffect(() => {
    fetchBuildings();
    fetchTariffs();
  }, []);

  useEffect(() => {
    if (activeTab === 'members') void fetchMembers();
    if (activeTab === 'subscription') void fetchSubscription();
  }, [activeTab, user?.organization?.id]);

  const fetchMembers = async () => {
    if (!user?.organization?.id) return;
    try {
      const [memberResponse, invitationResponse] = await Promise.all([
        api.get(`/organizations/${user.organization.id}/members`),
        isOrgAdmin ? api.get(`/organizations/${user.organization.id}/invitations`) : Promise.resolve({ data: { invitations: [] } }),
      ]);
      setMembers(memberResponse.data.members || []);
      setInvitations(invitationResponse.data.invitations || []);
    } catch (err: any) { setMemberMessage(err.response?.data?.error || 'Organization members could not be loaded.'); }
  };

  const inviteMember = async (event: React.FormEvent) => {
    event.preventDefault(); setInviteToken(''); setMemberMessage('');
    try {
      const result = await api.post(`/organizations/${user?.organization?.id}/invitations`, inviteForm);
      setInviteToken(result.data.invitation.token);
      setMemberMessage('Invitation created. Send this one-time token to the invitee using a secure channel.');
      setInviteForm({ email: '', role: 'VIEWER' }); await fetchMembers();
    } catch (err: any) { setMemberMessage(err.response?.data?.error || 'Invitation could not be created.'); }
  };

  const updateMemberRole = async (memberId: string, role: string) => {
    try { await api.patch(`/organizations/${user?.organization?.id}/members/${memberId}`, { role }); await fetchMembers(); }
    catch (err: any) { setMemberMessage(err.response?.data?.error || 'Role could not be updated.'); }
  };

  const deactivateMember = async (memberId: string) => {
    try { await api.delete(`/organizations/${user?.organization?.id}/members/${memberId}`); await fetchMembers(); }
    catch (err: any) { setMemberMessage(err.response?.data?.error || 'Membership could not be deactivated.'); }
  };

  const fetchSubscription = async () => {
    if (!user?.organization?.id) return;
    try { setSubscription((await api.get(`/organizations/${user.organization.id}/subscription`)).data); }
    catch (err: any) { setSubscriptionMessage(err.response?.data?.error || 'Subscription details could not be loaded.'); }
  };

  const scheduleCancellation = async () => {
    try {
      await api.post(`/organizations/${user?.organization?.id}/subscription/cancel`);
      setSubscriptionMessage('Cancellation scheduled. No payment provider is connected, so no payment was taken.');
      await fetchSubscription();
    } catch (err: any) { setSubscriptionMessage(err.response?.data?.error || 'Cancellation could not be scheduled.'); }
  };

  const fetchTariffs = async () => {
    if (!user?.organization?.id) return;
    try { const res = await api.get(`/organizations/${user.organization.id}`); setTariffs(res.data.organization?.tariffs || []); }
    catch (err) { console.error('Failed to load tariffs:', err); }
  };

  const selectTariffForEdit = (tariff: any) => {
    setEditingTariffId(tariff.id);
    const tariffTz = tariff.timezone || tariffTimezone;
    setTariffEditor({ tariffName: tariff.tariffName, tariffType: tariff.tariffType, status: tariff.status || 'ACTIVE', providerName: tariff.providerName || '', consumerCategory: tariff.consumerCategory || '', currency: tariff.currency || currency, billingCycle: tariff.billingCycle || '', timezone: tariffTz, effectiveFrom: tariffLocalDate(tariff.effectiveFrom, tariffTz), effectiveTo: tariffLocalDate(tariff.effectiveTo, tariffTz), pricePerKwh: tariff.pricePerKwh == null ? '' : String(tariff.pricePerKwh),
      demandChargePerKw: tariff.demandChargePerKw == null ? '' : String(tariff.demandChargePerKw), demandWindowMinutes: tariff.demandWindowMinutes,
      sanctionedDemandKw: tariff.sanctionedDemandKw == null ? '' : String(tariff.sanctionedDemandKw), electricityDutyPercent: tariff.electricityDutyPercent == null ? '' : String(tariff.electricityDutyPercent), fuelAdjustmentPerKwh: tariff.fuelAdjustmentPerKwh == null ? '' : String(tariff.fuelAdjustmentPerKwh), surchargePerKwh: tariff.surchargePerKwh == null ? '' : String(tariff.surchargePerKwh), powerFactorThreshold: tariff.powerFactorThreshold == null ? '' : String(tariff.powerFactorThreshold), powerFactorAdjustmentPerKwh: tariff.powerFactorAdjustmentPerKwh == null ? '' : String(tariff.powerFactorAdjustmentPerKwh),
      allowGridExport: tariff.allowGridExport, exportPricePerKwh: tariff.exportPricePerKwh == null ? '' : String(tariff.exportPricePerKwh),
      fixedCharge: tariff.fixedCharge == null ? '' : String(tariff.fixedCharge), carbonEmissionKgPerKwh: tariff.carbonEmissionKgPerKwh == null ? '' : String(tariff.carbonEmissionKgPerKwh),
      energyUnit: tariff.energyUnit || 'KWH', connectionScope: tariff.connectionScope || 'DEFAULT', slabCalculation: tariff.slabCalculation || 'PROGRESSIVE', demandChargeBasis: tariff.demandChargeBasis || '', demandBillingFrequency: tariff.demandBillingFrequency || '', demandChargeRate: tariff.demandChargeRate == null ? '' : String(tariff.demandChargeRate), contractedDemandKw: tariff.contractedDemandKw == null ? '' : String(tariff.contractedDemandKw), contractedDemandKva: tariff.contractedDemandKva == null ? '' : String(tariff.contractedDemandKva), minimumBillingDemand: tariff.minimumBillingDemand == null ? '' : String(tariff.minimumBillingDemand), minimumBillingDemandUnit: tariff.minimumBillingDemandUnit || '', fixedChargeBasis: tariff.fixedChargeBasis || 'FLAT_PER_CYCLE', fixedBillingFrequency: tariff.fixedBillingFrequency || '',
      periods: (tariff.periods || []).map((p: any) => ({ ...p, pricePerKwh: String(p.pricePerKwh), effectiveFrom: tariffLocalDate(p.effectiveFrom, tariffTz), effectiveTo: tariffLocalDate(p.effectiveTo, tariffTz), applicableDays: Array.isArray(p.applicableDaysJson) ? p.applicableDaysJson.join(',') : '' })), slabs: (tariff.slabs || []).map((s: any) => ({ ...s, effectiveFrom: tariffLocalDate(s.effectiveFrom, tariffTz), effectiveTo: tariffLocalDate(s.effectiveTo, tariffTz) })), components: (tariff.components || []).map((c: any) => ({ ...c, explicitBaseAmount: c.explicitBaseAmount == null ? '' : String(c.explicitBaseAmount), effectiveFrom: tariffLocalDate(c.effectiveFrom, tariffTz), effectiveTo: tariffLocalDate(c.effectiveTo, tariffTz), rate: String(c.rate) })) });
  };

  const startTariffVersion = (tariff: any) => {
    selectTariffForEdit(tariff);
    setEditingTariffId('');
    setTariffEditor((current: any) => ({ ...current, status: 'DRAFT', effectiveFrom: '', effectiveTo: '', periods: (current.periods || []).map((p: any) => ({ ...p, effectiveFrom: '', effectiveTo: '' })), slabs: (current.slabs || []).map((s: any) => ({ ...s, effectiveFrom: '', effectiveTo: '' })), components: (current.components || []).map((c: any) => ({ ...c, effectiveFrom: '', effectiveTo: '' })) }));
    setTariffMessage('New draft version copied. Set its effective dates and verify each copied rate against the source schedule.');
  };

  const saveTariff = async (event: React.FormEvent) => {
    event.preventDefault(); setTariffMessage('');
    try {
      const fullPayload = { ...tariffEditor, pricePerKwh: tariffEditor.pricePerKwh === '' ? null : Number(tariffEditor.pricePerKwh),
        effectiveFrom: tariffEditor.effectiveFrom || null, effectiveTo: tariffEditor.effectiveTo || null,
        sanctionedDemandKw: tariffEditor.sanctionedDemandKw === '' ? null : Number(tariffEditor.sanctionedDemandKw), electricityDutyPercent: tariffEditor.electricityDutyPercent === '' ? null : Number(tariffEditor.electricityDutyPercent), fuelAdjustmentPerKwh: tariffEditor.fuelAdjustmentPerKwh === '' ? null : Number(tariffEditor.fuelAdjustmentPerKwh), surchargePerKwh: tariffEditor.surchargePerKwh === '' ? null : Number(tariffEditor.surchargePerKwh), powerFactorThreshold: tariffEditor.powerFactorThreshold === '' ? null : Number(tariffEditor.powerFactorThreshold), powerFactorAdjustmentPerKwh: tariffEditor.powerFactorAdjustmentPerKwh === '' ? null : Number(tariffEditor.powerFactorAdjustmentPerKwh),
        demandChargeRate: tariffEditor.demandChargeRate === '' ? null : Number(tariffEditor.demandChargeRate),
        exportPricePerKwh: tariffEditor.allowGridExport ? Number(tariffEditor.exportPricePerKwh) : null,
        fixedCharge: tariffEditor.fixedCharge === '' ? null : Number(tariffEditor.fixedCharge),
        carbonEmissionKgPerKwh: tariffEditor.carbonEmissionKgPerKwh === '' ? null : Number(tariffEditor.carbonEmissionKgPerKwh),
        contractedDemandKw: tariffEditor.contractedDemandKw === '' ? null : Number(tariffEditor.contractedDemandKw), contractedDemandKva: tariffEditor.contractedDemandKva === '' ? null : Number(tariffEditor.contractedDemandKva), minimumBillingDemand: tariffEditor.minimumBillingDemand === '' ? null : Number(tariffEditor.minimumBillingDemand),
        periods: tariffEditor.tariffType === 'TIME_OF_USE' ? tariffEditor.periods.map((p: any) => ({ periodName: p.periodName, startTime: p.startTime, endTime: p.endTime, dayType: p.dayType, pricePerKwh: Number(p.pricePerKwh), adjustmentType: p.adjustmentType || 'ABSOLUTE', energyUnit: p.energyUnit || tariffEditor.energyUnit, applicableDays: typeof p.applicableDays === 'string' ? p.applicableDays.split(',').map((d: string) => d.trim()).filter(Boolean) : p.applicableDays, season: p.season || null, effectiveFrom: p.effectiveFrom || null, effectiveTo: p.effectiveTo || null })) : [], slabs: tariffEditor.tariffType === 'TIERED' ? tariffEditor.slabs.map((s: any) => ({ lowerKwh: Number(s.lowerKwh), upperKwh: s.upperKwh === '' ? null : Number(s.upperKwh), pricePerKwh: Number(s.pricePerKwh), energyUnit: tariffEditor.energyUnit, billingCycle: tariffEditor.billingCycle, progressive: tariffEditor.slabCalculation !== 'NON_PROGRESSIVE', effectiveFrom: tariffEditor.effectiveFrom || null, effectiveTo: tariffEditor.effectiveTo || null })) : [] };
      const payload = editingTariffId && tariffEditor.status === 'ACTIVE' ? { effectiveTo: tariffEditor.effectiveTo || null } : fullPayload;
      if (!user?.organization?.id) throw new Error('Organization context is unavailable.');
      if (editingTariffId) await api.put(`/organizations/${user.organization.id}/tariffs/${editingTariffId}`, payload);
      else await api.post(`/organizations/${user.organization.id}/tariffs`, payload);
      setTariffMessage('Tariff saved.'); setEditingTariffId(''); await fetchTariffs();
      setTariffEditor({ ...freshTariffEditor, currency: user?.organization?.currency || 'INR', timezone: tariffTimezone });
    } catch (err: any) { setTariffMessage(err.response?.data?.error || err.message || 'Tariff could not be saved.'); }
  };

  const fetchBuildings = async () => {
    try {
      const res = await api.get('/buildings');
      setBuildings(res.data.buildings || []);
    } catch (err) {
      console.error('Failed to load buildings:', err);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (user?.organization?.id) {
        await api.put(`/organizations/${user.organization.id}`, {
          name: orgName,
          industryType: industry,
          timezone,
          currency: currency.trim().toUpperCase(),
        });
        await refreshUser();
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }
    } catch (err) {
      console.error('Failed to save profile:', err);
    }
  };

  const handleAddBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBldgName) return;
    try {
      await api.post('/buildings', {
        name: newBldgName,
        buildingType: newBldgType,
        totalArea: newBldgArea ? parseFloat(newBldgArea) : null,
      });
      setNewBldgName('');
      setNewBldgArea('');
      fetchBuildings();
    } catch (err) {
      console.error('Failed to add building:', err);
    }
  };

  const handleAddMeter = async (event: React.FormEvent, buildingId: string) => {
    event.preventDefault();
    const meterName = (newMeterNames[buildingId] || '').trim();
    if (!meterName) return;
    setMeterMessages((messages) => ({ ...messages, [buildingId]: '' }));
    try {
      await api.post(`/buildings/${buildingId}/meters`, { meterName, meterType: newMeterTypes[buildingId] || 'MAIN_FEEDER' });
      setNewMeterNames((names) => ({ ...names, [buildingId]: '' }));
      setMeterMessages((messages) => ({ ...messages, [buildingId]: 'Meter added. Select it in Dataset Imports to map source readings.' }));
      await fetchBuildings();
    } catch (err: any) {
      setMeterMessages((messages) => ({ ...messages, [buildingId]: err.response?.data?.error || 'Meter could not be added.' }));
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-bold text-white tracking-tight">Organization & Infrastructure Settings</h1>
        <p className="text-xs text-slate-400">
          Configure organization profiles, multi-tier building hierarchies, electricity tariffs and role policies
        </p>
      </div>

      {/* Tabs */}
      <nav aria-label="Organization settings" className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        <button
          aria-pressed={activeTab === 'profile'}
          onClick={() => setActiveTab('profile')}
          className={`flex min-h-10 items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
            activeTab === 'profile'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>Organization Profile</span>
        </button>

        <button
          aria-pressed={activeTab === 'buildings'}
          onClick={() => setActiveTab('buildings')}
          className={`flex min-h-10 items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
            activeTab === 'buildings'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>Buildings & Hierarchy ({buildings.length})</span>
        </button>

        <button
          aria-pressed={activeTab === 'tariffs'}
          onClick={() => setActiveTab('tariffs')}
          className={`flex min-h-10 items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
            activeTab === 'tariffs'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <DollarSign className="w-4 h-4" />
          <span>Electricity Tariffs</span>
        </button>

        <button aria-pressed={activeTab === 'members'} onClick={() => setActiveTab('members')}
          className={`flex min-h-10 items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'members' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}>
          <Users className="w-4 h-4" /><span>Users & Roles</span>
        </button>

        <button aria-pressed={activeTab === 'subscription'} onClick={() => setActiveTab('subscription')}
          className={`flex min-h-10 items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'subscription' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}>
          <DollarSign className="w-4 h-4" /><span>Plan & Usage</span>
        </button>
      </nav>

      {/* Tab 1: Profile */}
      {activeTab === 'profile' && (
        <div className="bg-slate-900 border border-slate-800 p-6 rounded-xl max-w-2xl space-y-4">
          <h3 className="text-sm font-bold text-white">General Information</h3>

          {saveSuccess && (
            <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs p-3 rounded-lg flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4" />
              <span>Organization settings updated successfully.</span>
            </div>
          )}

          <form onSubmit={handleSaveProfile} className="space-y-4 text-xs">
            <div>
              <label className="text-slate-300 block mb-1 font-semibold">Organization Name</label>
              <input
                type="text"
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white"
              />
            </div>

            <div>
              <label className="text-slate-300 block mb-1 font-semibold">Industry Vertical</label>
              <select
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white"
              >
                <option value="HIGHER_EDUCATION">Colleges and Universities</option>
                <option value="MANUFACTURING">Manufacturing and Industrial</option>
                <option value="HOSPITAL">Hospitals and Healthcare</option>
                <option value="COMMERCIAL">Commercial Buildings and Offices</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-slate-300 block mb-1 font-semibold">Timezone</label>
                <input
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white font-mono"
                />
              </div>

              <div>
                <label className="text-slate-300 block mb-1 font-semibold">Accounting Currency</label>
                <input
                  type="text"
                  value={currency}
                  maxLength={3}
                  onChange={(e) => setCurrency(e.target.value.replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase())}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white font-mono"
                />
                <p className="mt-1 text-xs text-slate-400">Three-letter ISO code. INR displays as ₹. Monetary estimates require a configured tariff.</p>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                className="flex items-center space-x-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold px-4 py-2 rounded-lg text-xs transition-colors"
              >
                <Save className="w-4 h-4" />
                <span>Save Profile Changes</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tab 2: Buildings */}
      {activeTab === 'buildings' && (
        <div className="space-y-6">
          {/* Add Building Form */}
          <div className="bg-slate-900 border border-slate-800 p-5 rounded-xl">
            <h3 className="text-xs font-bold text-white uppercase tracking-wider mb-3">
              Register New Building / Facility
            </h3>
            {canManageInfrastructure && <form onSubmit={handleAddBuilding} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <input
                  type="text"
                  placeholder="Building Name"
                  required
                  value={newBldgName}
                  onChange={(e) => setNewBldgName(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white"
                />
              </div>
              <div>
                <select
                  value={newBldgType}
                  onChange={(e) => setNewBldgType(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white"
                >
                  <option value="ACADEMIC">Academic Block</option>
                  <option value="LAB">Laboratory / Research</option>
                  <option value="LIBRARY">Library</option>
                  <option value="RESIDENTIAL">Hostel / Residential</option>
                  <option value="AUDITORIUM">Auditorium / Hall</option>
                </select>
              </div>
              <div>
                <input
                  type="number"
                  placeholder="Area (sq ft)"
                  value={newBldgArea}
                  onChange={(e) => setNewBldgArea(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg p-2 text-white font-mono"
                />
              </div>
              <div>
                <button
                  type="submit"
                  className="w-full flex items-center justify-center space-x-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold p-2 rounded-lg transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Building</span>
                </button>
              </div>
            </form>}
          </div>

          {/* Buildings List */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {buildings.map((b) => (
              <div key={b.id} className="bg-slate-900 border border-slate-800 p-4 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-white">{b.name}</h4>
                  <span className="text-[10px] bg-emerald-500/20 text-emerald-300 font-bold px-1.5 py-0.5 rounded uppercase">
                    {b.buildingType}
                  </span>
                </div>
                <div className="text-xs text-slate-400">
                  Total Floor Area: <strong className="text-slate-200 font-mono">{b.totalArea?.toLocaleString() || '45,000'} sq ft</strong>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-800">
                  <span>{b.rooms?.length || 0} Sub-Rooms</span>
                  <span>{b.meters?.length || 0} Meters</span>
                  <span>{b.solar?.length ? 'Solar Active' : 'No Solar'}</span>
                </div>
                {b.meters?.length > 0 && <ul className="space-y-1 text-[11px] text-slate-400">
                  {b.meters.map((meter: any) => <li key={meter.id}>{meter.meterName} · {meter.meterType}</li>)}
                </ul>}
                {canManageInfrastructure && <form onSubmit={(event) => void handleAddMeter(event, b.id)} className="grid grid-cols-[1fr_auto] gap-2 border-t border-slate-800 pt-3">
                  <input aria-label={`Meter name for ${b.name}`} required maxLength={120} value={newMeterNames[b.id] || ''}
                    onChange={(event) => setNewMeterNames((names) => ({ ...names, [b.id]: event.target.value }))}
                    placeholder="Meter name" className="min-w-0 rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
                  <select aria-label={`Meter type for ${b.name}`} value={newMeterTypes[b.id] || 'MAIN_FEEDER'}
                    onChange={(event) => setNewMeterTypes((types) => ({ ...types, [b.id]: event.target.value }))}
                    className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white">
                    <option value="MAIN_FEEDER">Main feeder</option><option value="SUB_METER">Sub-meter</option>
                    <option value="HVAC">HVAC</option><option value="LIGHTING">Lighting</option><option value="PLUG_LOAD">Plug load</option>
                  </select>
                  <button type="submit" className="col-span-2 rounded-lg bg-slate-800 px-3 py-2 text-xs text-emerald-300 hover:bg-slate-700">Add meter</button>
                  {meterMessages[b.id] && <p role="status" className="col-span-2 text-[11px] text-emerald-300">{meterMessages[b.id]}</p>}
                </form>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: Tariffs */}
      {activeTab === 'tariffs' && (
        <div className="space-y-4">
          <p className="text-xs text-slate-400">Organization-configured import, export, demand and emissions terms. Optimization only uses rates effective across the selected forecast.</p>
          <form onSubmit={saveTariff} className="bg-slate-900 border border-slate-800 p-5 rounded-xl space-y-3">
            <div className="flex items-center justify-between"><h3 className="text-sm font-semibold text-white">{editingTariffId ? 'Edit tariff' : 'Add tariff configuration'}</h3>{editingTariffId && <button type="button" onClick={() => { setEditingTariffId(''); setTariffEditor({ ...freshTariffEditor, currency: user?.organization?.currency || 'INR', timezone: tariffTimezone }); }} className="text-xs text-slate-400">Cancel edit</button>}</div>
            <p className="text-xs text-amber-200">No IIIT Delhi rate has been prefilled. Keep this tariff as a draft until you enter verified bill or tariff-schedule values.</p>
            <section className="grid gap-2 rounded-lg border border-slate-800 p-3 sm:grid-cols-3"><label className="text-[11px] text-slate-400">Energy billing unit<select aria-label="Energy billing unit" value={tariffEditor.energyUnit} onChange={e => setTariffEditor({ ...tariffEditor, energyUnit: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="KWH">INR / kWh</option><option value="KVAH">INR / kVAh</option><option value="MWH">INR / MWh</option></select></label><label className="text-[11px] text-slate-400">Connection scope<input value={tariffEditor.connectionScope} onChange={e => setTariffEditor({ ...tariffEditor, connectionScope: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" /></label><label className="text-[11px] text-slate-400">Slab calculation<select value={tariffEditor.slabCalculation} onChange={e => setTariffEditor({ ...tariffEditor, slabCalculation: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="PROGRESSIVE">Progressive</option><option value="NON_PROGRESSIVE">Non-progressive</option></select></label></section>
            <section className="grid gap-2 rounded-lg border border-slate-800 p-3 sm:grid-cols-3"><h4 className="text-xs font-semibold uppercase text-slate-300 sm:col-span-3">Demand and fixed billing basis</h4><label className="text-[11px] text-slate-400">Demand charge basis<select value={tariffEditor.demandChargeBasis} onChange={e => setTariffEditor({ ...tariffEditor, demandChargeBasis: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="">Not configured</option><option value="PER_KW_MONTH">Per kW/month</option><option value="PER_KVA_MONTH">Per kVA/month</option><option value="PER_BILLING_KW">Per kW billing demand</option><option value="PER_BILLING_KVA">Per kVA billing demand</option></select></label><input type="number" min="0" step="any" value={tariffEditor.contractedDemandKw} onChange={e => setTariffEditor({ ...tariffEditor, contractedDemandKw: e.target.value })} placeholder="Contracted demand kW" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input type="number" min="0" step="any" value={tariffEditor.contractedDemandKva} onChange={e => setTariffEditor({ ...tariffEditor, contractedDemandKva: e.target.value })} placeholder="Contracted demand kVA" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><label className="text-[11px] text-slate-400">Fixed charge basis<select value={tariffEditor.fixedChargeBasis} onChange={e => setTariffEditor({ ...tariffEditor, fixedChargeBasis: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="FLAT_PER_CYCLE">Flat per cycle</option><option value="PER_KW_MONTH">Per kW/month</option><option value="PER_KVA_MONTH">Per kVA/month</option></select></label><p className="text-[11px] text-slate-400 sm:col-span-2">Actual billing demand is not inferred from kWh. Demand charges need matching billing demand readings to be calculated.</p></section>
            <section className="space-y-2 rounded-lg border border-slate-800 p-3"><div className="flex items-center justify-between"><h4 className="text-xs font-semibold uppercase text-slate-300">Additional bill components</h4><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, components: [...tariffEditor.components, { name: '', calculationType: 'PERCENTAGE', calculationBasis: 'ENERGY_CHARGES', rate: '', explicitBaseAmount: '', mandatory: false, classification: 'SURCHARGE', includeInEstimatedTotal: false, sourceReference: '', notes: '', effectiveFrom: tariffEditor.effectiveFrom || null, effectiveTo: tariffEditor.effectiveTo || null }] })} className="text-xs text-emerald-300">Add component</button></div>{tariffEditor.components.map((component: any, index: number) => <div key={index} className="grid gap-2 rounded border border-slate-800 p-2 sm:grid-cols-3"><input aria-label={`Component ${index + 1} name`} value={component.name} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, name: e.target.value } : c) })} placeholder="Name" className="rounded bg-slate-950 p-2 text-xs text-white"/><select aria-label={`Component ${index + 1} type`} value={component.calculationType} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, calculationType: e.target.value } : c) })} className="rounded bg-slate-950 p-2 text-xs text-white">{['PERCENTAGE','INR_PER_KWH','INR_PER_KVAH','INR_PER_KW','INR_PER_KVA','FLAT_PER_CYCLE'].map(x => <option key={x}>{x}</option>)}</select><select aria-label={`Component ${index + 1} basis`} value={component.calculationBasis} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, calculationBasis: e.target.value } : c) })} className="rounded bg-slate-950 p-2 text-xs text-white">{['ENERGY_CHARGES','FIXED_CHARGES','DEMAND_CHARGES','ELIGIBLE_TOTAL','EXPLICIT_BASE'].map(x => <option key={x}>{x}</option>)}</select><input type="number" min="0" step="any" value={component.rate} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, rate: e.target.value } : c) })} placeholder="Rate" className="rounded bg-slate-950 p-2 text-xs text-white"/>{component.calculationBasis === 'EXPLICIT_BASE' && <input aria-label={`Component ${index + 1} explicit base amount`} type="number" min="0" step="any" value={component.explicitBaseAmount || ''} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, explicitBaseAmount: e.target.value } : c) })} placeholder="Explicit base amount" className="rounded bg-slate-950 p-2 text-xs text-white"/>}<input value={component.sourceReference || ''} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, sourceReference: e.target.value } : c) })} placeholder="Source document/reference" className="rounded bg-slate-950 p-2 text-xs text-white"/><input type="date" aria-label={`Component ${index + 1} effective from`} value={component.effectiveFrom || ""} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, effectiveFrom: e.target.value || null } : c) })} className="rounded bg-slate-950 p-2 text-xs text-white"/><input type="date" aria-label={`Component ${index + 1} effective to`} value={component.effectiveTo || ""} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, effectiveTo: e.target.value || null } : c) })} className="rounded bg-slate-950 p-2 text-xs text-white"/><select aria-label={`Component ${index + 1} classification`} value={component.classification || "SURCHARGE"} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, classification: e.target.value } : c) })} className="rounded bg-slate-950 p-2 text-xs text-white"><option>TAX</option><option>SURCHARGE</option><option>FEE</option><option>REBATE</option><option>OTHER</option></select><input value={component.billingFrequency || ""} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, billingFrequency: e.target.value } : c) })} placeholder="Billing frequency" className="rounded bg-slate-950 p-2 text-xs text-white"/><input value={component.notes || ""} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, notes: e.target.value } : c) })} placeholder="Notes / explicit base details" className="rounded bg-slate-950 p-2 text-xs text-white"/><div className="flex items-center justify-between text-[11px] text-slate-300"><label><input type="checkbox" checked={component.mandatory} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, mandatory: e.target.checked } : c) })}/> Required</label><label><input type="checkbox" checked={component.includeInEstimatedTotal} onChange={e => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.map((c: any, i: number) => i === index ? { ...c, includeInEstimatedTotal: e.target.checked } : c) })}/> Include estimate</label><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, components: tariffEditor.components.filter((_: any, i: number) => i !== index) })} className="text-rose-300">Remove</button></div></div>)}</section>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <select value={tariffEditor.status} onChange={e => setTariffEditor({ ...tariffEditor, status: e.target.value })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="DRAFT">Draft</option><option value="ACTIVE">Active</option></select>
              <input required value={tariffEditor.tariffName} onChange={e => setTariffEditor({ ...tariffEditor, tariffName: e.target.value })} placeholder="Tariff name" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <select value={tariffEditor.tariffType} onChange={e => setTariffEditor({ ...tariffEditor, tariffType: e.target.value })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="FLAT">Flat</option><option value="TIME_OF_USE">Time of use</option><option value="TIERED">Slab based</option><option value="DEMAND_PEAK">Demand peak</option></select>
              <input required={tariffEditor.status === 'ACTIVE' && tariffEditor.tariffType !== 'TIERED'} type="number" min="0" step="any" value={tariffEditor.pricePerKwh} onChange={e => setTariffEditor({ ...tariffEditor, pricePerKwh: e.target.value })} placeholder={`Base price / ${tariffEditor.currency} / ${tariffEditor.energyUnit}`} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} value={tariffEditor.providerName} onChange={e => setTariffEditor({ ...tariffEditor, providerName: e.target.value })} placeholder="Provider / utility (from bill)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} value={tariffEditor.consumerCategory} onChange={e => setTariffEditor({ ...tariffEditor, consumerCategory: e.target.value })} placeholder="Consumer category (from bill)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} maxLength={3} value={tariffEditor.currency} onChange={e => setTariffEditor({ ...tariffEditor, currency: e.target.value.toUpperCase() })} placeholder="Currency code, e.g. INR" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} value={tariffEditor.billingCycle} onChange={e => setTariffEditor({ ...tariffEditor, billingCycle: e.target.value })} placeholder="Billing cycle" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} type="date" value={tariffEditor.effectiveFrom} onChange={e => setTariffEditor({ ...tariffEditor, effectiveFrom: e.target.value })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="date" value={tariffEditor.effectiveTo} onChange={e => setTariffEditor({ ...tariffEditor, effectiveTo: e.target.value })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input required={tariffEditor.status === 'ACTIVE'} value={tariffEditor.timezone} onChange={e => setTariffEditor({ ...tariffEditor, timezone: e.target.value })} placeholder="IANA tariff timezone" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.demandChargeRate} onChange={e => setTariffEditor({ ...tariffEditor, demandChargeRate: e.target.value })} placeholder={`Demand rate / ${currency} / configured basis`} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.sanctionedDemandKw} onChange={e => setTariffEditor({ ...tariffEditor, sanctionedDemandKw: e.target.value })} placeholder="Sanctioned demand (kW)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <select value={tariffEditor.demandWindowMinutes} onChange={e => setTariffEditor({ ...tariffEditor, demandWindowMinutes: Number(e.target.value) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value={15}>15-minute demand window</option><option value={30}>30-minute demand window</option><option value={60}>60-minute demand window</option></select>
              <input type="number" min="0" step="any" value={tariffEditor.fixedCharge} onChange={e => setTariffEditor({ ...tariffEditor, fixedCharge: e.target.value })} placeholder={`Fixed charge / ${currency}`} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.electricityDutyPercent} onChange={e => setTariffEditor({ ...tariffEditor, electricityDutyPercent: e.target.value })} placeholder="Electricity duty (%)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.fuelAdjustmentPerKwh} onChange={e => setTariffEditor({ ...tariffEditor, fuelAdjustmentPerKwh: e.target.value })} placeholder="Fuel adjustment / kWh" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.surchargePerKwh} onChange={e => setTariffEditor({ ...tariffEditor, surchargePerKwh: e.target.value })} placeholder="Surcharge / kWh" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" max="1" step="0.01" value={tariffEditor.powerFactorThreshold} onChange={e => setTariffEditor({ ...tariffEditor, powerFactorThreshold: e.target.value })} placeholder="Power-factor threshold (0–1)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" step="any" value={tariffEditor.powerFactorAdjustmentPerKwh} onChange={e => setTariffEditor({ ...tariffEditor, powerFactorAdjustmentPerKwh: e.target.value })} placeholder="Power-factor adjustment / kWh (+/-)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <input type="number" min="0" step="any" value={tariffEditor.carbonEmissionKgPerKwh} onChange={e => setTariffEditor({ ...tariffEditor, carbonEmissionKgPerKwh: e.target.value })} placeholder="Grid emissions kg / kWh" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={tariffEditor.allowGridExport} onChange={e => setTariffEditor({ ...tariffEditor, allowGridExport: e.target.checked })} />Grid export permitted by contract</label>
            {tariffEditor.allowGridExport && <input required type="number" min="0" step="any" value={tariffEditor.exportPricePerKwh} onChange={e => setTariffEditor({ ...tariffEditor, exportPricePerKwh: e.target.value })} placeholder={`Export compensation / ${currency} / kWh`} className="max-w-sm rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />}
            {tariffEditor.tariffType === 'TIME_OF_USE' && <div className="space-y-2"><div className="flex items-center justify-between"><span className="text-xs text-slate-300">Time-of-use periods (tariff timezone, e.g. Asia/Kolkata)</span><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, periods: [...tariffEditor.periods, { periodName: '', startTime: '00:00', endTime: '23:59', dayType: 'ALL', pricePerKwh: '', adjustmentType: 'ABSOLUTE', energyUnit: tariffEditor.energyUnit, applicableDays: '', season: '', effectiveFrom: tariffEditor.effectiveFrom, effectiveTo: tariffEditor.effectiveTo }] })} className="text-xs text-emerald-300">Add period</button></div>{tariffEditor.periods.map((period: any, index: number) => <div key={index} className="grid gap-2 rounded border border-slate-800 p-2 sm:grid-cols-4"><input required value={period.periodName} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, periodName: e.target.value } : p) })} placeholder="Peak / normal / off-peak" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" /><input required type="time" value={period.startTime} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, startTime: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" /><input required type="text" aria-label={`Period ${index + 1} end time`} placeholder="23:59 or 24:00" value={period.endTime} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, endTime: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" /><select aria-label={`Period ${index + 1} days`} value={period.dayType} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, dayType: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option>ALL</option><option>WEEKDAY</option><option>WEEKEND</option></select><input aria-label={`Period ${index + 1} applicable weekdays`} value={period.applicableDays || ''} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, applicableDays: e.target.value } : p) })} placeholder="Optional days: MON,TUE,…" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><select aria-label={`Period ${index + 1} adjustment type`} value={period.adjustmentType || 'ABSOLUTE'} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, adjustmentType: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option value="ABSOLUTE">Absolute rate</option><option value="PERCENTAGE">Percentage surcharge/rebate</option></select><div className="flex gap-1"><input required type="number" step="any" value={period.pricePerKwh} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, pricePerKwh: e.target.value } : p) })} placeholder={period.adjustmentType === 'PERCENTAGE' ? 'Adjustment %' : `Rate / ${tariffEditor.energyUnit}`} className="min-w-0 rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" /><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.filter((_: any, i: number) => i !== index) })} className="px-2 text-rose-300">×</button></div><input aria-label={`Period ${index + 1} season`} value={period.season || ''} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, season: e.target.value } : p) })} placeholder="Season (optional)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input aria-label={`Period ${index + 1} effective from`} type="date" value={period.effectiveFrom || ''} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, effectiveFrom: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input aria-label={`Period ${index + 1} effective to`} type="date" value={period.effectiveTo || ''} onChange={e => setTariffEditor({ ...tariffEditor, periods: tariffEditor.periods.map((p: any, i: number) => i === index ? { ...p, effectiveTo: e.target.value } : p) })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/></div>)}</div>}
            {tariffEditor.tariffType === 'TIERED' && <div className="space-y-2"><div className="flex items-center justify-between"><span className="text-xs text-slate-300">Consumption slabs (from bill)</span><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, slabs: [...tariffEditor.slabs, { lowerKwh: tariffEditor.slabs.length ? String(tariffEditor.slabs[tariffEditor.slabs.length - 1].upperKwh || '') : '0', upperKwh: '', pricePerKwh: '' }] })} className="text-xs text-emerald-300">Add slab</button></div>{tariffEditor.slabs.map((slab: any, index: number) => <div key={index} className="grid gap-2 sm:grid-cols-4"><input type="number" min="0" value={slab.lowerKwh} onChange={e => setTariffEditor({ ...tariffEditor, slabs: tariffEditor.slabs.map((s: any, i: number) => i === index ? { ...s, lowerKwh: e.target.value } : s) })} placeholder="From kWh" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input type="number" min="0" value={slab.upperKwh} onChange={e => setTariffEditor({ ...tariffEditor, slabs: tariffEditor.slabs.map((s: any, i: number) => i === index ? { ...s, upperKwh: e.target.value } : s) })} placeholder="To kWh (blank = open)" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input type="number" min="0" step="any" value={slab.pricePerKwh} onChange={e => setTariffEditor({ ...tariffEditor, slabs: tariffEditor.slabs.map((s: any, i: number) => i === index ? { ...s, pricePerKwh: e.target.value } : s) })} placeholder="Rate / kWh" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><button type="button" onClick={() => setTariffEditor({ ...tariffEditor, slabs: tariffEditor.slabs.filter((_: any, i: number) => i !== index) })} className="text-xs text-rose-300">Remove slab</button></div>)}</div>}
            {tariffMessage && <p className="text-xs text-amber-300">{tariffMessage}</p>}
            <button className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white">Save tariff</button>
          </form>
          {!tariffs.length && <div className="bg-slate-900 border border-slate-800 p-5 rounded-xl text-sm text-slate-400">No tariff is configured. Cost optimization is unavailable until tariff values are provided.</div>}
          {tariffs.map(tariff => <div key={tariff.id} className="bg-slate-900 border border-slate-800 p-5 rounded-xl space-y-3">
            <div className="flex justify-between"><h3 className="text-sm font-bold text-white">{tariff.tariffName}</h3><div className="flex gap-3"><button onClick={() => selectTariffForEdit(tariff)} className="text-xs text-slate-300">{tariff.status === 'ACTIVE' ? 'Close version dates' : 'Edit draft'}</button><button onClick={() => startTariffVersion(tariff)} className="text-xs text-emerald-300">New version</button></div></div><span className="text-xs text-emerald-300">{tariffDisplayStatus(tariff)} · {tariff.tariffType}</span>
            <div className="text-xs text-slate-300">{tariff.status || 'ACTIVE'} · {tariff.currency || currency} {tariff.pricePerKwh == null ? 'rate not configured' : `${tariff.pricePerKwh} / ${tariff.energyUnit || 'KWH'}`} · Effective from {new Date(tariff.effectiveFrom).toLocaleDateString()}{tariff.effectiveTo ? ` to ${new Date(tariff.effectiveTo).toLocaleDateString()}` : ''} · {tariff.timezone || timezone}</div>
            {(tariff.providerName || tariff.consumerCategory || tariff.billingCycle) && <div className="text-xs text-slate-400">{[tariff.providerName, tariff.consumerCategory, tariff.billingCycle].filter(Boolean).join(' · ')}</div>}
            {tariff.components?.map((component: any) => <div key={component.id} className="border-t border-slate-800 pt-2 text-xs text-slate-300">{component.name}: {component.calculationType} {component.rate} on {component.calculationBasis}{component.sourceReference ? ` · Source: ${component.sourceReference}` : ''}{component.includeInEstimatedTotal ? ' · included when inputs are supported' : ' · excluded from estimate'}</div>)}
            {tariff.periods?.map((period: any) => <div key={period.id} className="flex justify-between border-t border-slate-800 pt-2 text-xs"><span className="text-slate-300">{period.periodName} · {period.startTime}–{period.endTime} · {period.dayType}{period.season ? ` · ${period.season}` : ''}</span><span className="text-white">{period.adjustmentType === 'PERCENTAGE' ? `${period.pricePerKwh}% adjustment` : `${currency} ${period.pricePerKwh} / ${period.energyUnit || tariff.energyUnit || 'KWH'}`}</span></div>)}
            {tariff.slabs?.map((slab: any) => <div key={slab.id} className="flex justify-between border-t border-slate-800 pt-2 text-xs"><span className="text-slate-300">{slab.lowerKwh}–{slab.upperKwh ?? 'above'} {slab.energyUnit || tariff.energyUnit || 'KWH'} · {slab.progressive === false ? 'non-progressive' : 'progressive'}</span><span className="text-white">{tariff.currency || currency} {slab.pricePerKwh} / {slab.energyUnit || tariff.energyUnit || 'KWH'}</span></div>)}
            <div className="grid grid-cols-2 gap-2 border-t border-slate-800 pt-3 text-xs text-slate-400"><span>Grid export: {tariff.allowGridExport ? `${currency} ${tariff.exportPricePerKwh}/kWh` : 'Not allowed'}</span><span>Demand charge: {tariff.demandChargeRate == null ? 'Not configured' : `${currency} ${tariff.demandChargeRate} · ${tariff.demandChargeBasis || 'basis missing'}`}</span><span>Demand window: {tariff.demandWindowMinutes} min</span><span>Fixed charge: {currency} {tariff.fixedCharge} · {tariff.fixedChargeBasis || 'basis missing'}</span><span>Emissions factor: {tariff.carbonEmissionKgPerKwh == null ? 'Not configured' : `${tariff.carbonEmissionKgPerKwh} kg/kWh`}</span></div>
          </div>)}
        </div>
      )}

      {activeTab === 'members' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <div className="mb-3 flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-300" /><h3 className="text-sm font-semibold text-white">Organization membership</h3></div>
            <p className="mb-4 text-xs text-slate-400">Roles apply only to this organization. Organization administrators cannot grant platform administration.</p>
            {memberMessage && <p className="mb-3 text-xs text-amber-300">{memberMessage}</p>}
            {inviteToken && <div className="mb-4 break-all rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 font-mono text-xs text-amber-200">One-time invitation token: {inviteToken}<br />It expires after 72 hours. Deliver it through a trusted channel.</div>}
            {isOrgAdmin && <form onSubmit={inviteMember} className="mb-5 grid gap-2 sm:grid-cols-[1fr_180px_auto]">
              <input required type="email" value={inviteForm.email} onChange={e => setInviteForm({ ...inviteForm, email: e.target.value })} placeholder="colleague@university.edu" className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white" />
              <select value={inviteForm.role} onChange={e => setInviteForm({ ...inviteForm, role: e.target.value })} className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white">
                {['ENERGY_MANAGER', 'FACILITY_MANAGER', 'ANALYST', 'VIEWER'].map(role => <option key={role}>{role}</option>)}
              </select>
              <button className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white">Create invitation</button>
            </form>}
            <div className="divide-y divide-slate-800">
              {members.map(member => <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div><div className="text-xs font-semibold text-white">{member.user.name}</div><div className="text-[11px] text-slate-400">{member.user.email} · {member.status}</div></div>
                <div className="flex items-center gap-2">
                  {isOrgAdmin ? <select aria-label={`Role for ${member.user.email}`} value={member.role} disabled={member.status !== 'ACTIVE'} onChange={e => void updateMemberRole(member.id, e.target.value)} className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white">
                    {['ORG_ADMIN', 'ENERGY_MANAGER', 'FACILITY_MANAGER', 'ANALYST', 'VIEWER', 'DEPT_MANAGER'].map(role => <option key={role}>{role}</option>)}
                  </select> : <span className="text-xs text-slate-300">{member.role}</span>}
                  {isOrgAdmin && member.status === 'ACTIVE' && <button onClick={() => void deactivateMember(member.id)} className="text-xs text-rose-300">Revoke</button>}
                </div>
              </div>)}
            </div>
          </div>
          {isOrgAdmin && invitations.length > 0 && <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h3 className="mb-3 text-sm font-semibold text-white">Invitations</h3>
            {invitations.map(invite => <div key={invite.id} className="flex justify-between border-t border-slate-800 py-3 text-xs"><span className="text-slate-300">{invite.email} · {invite.role} · expires {new Date(invite.expiresAt).toLocaleString()}</span><span className="text-slate-400">{invite.acceptedAt ? 'Accepted' : invite.revokedAt ? 'Revoked' : 'Pending'}</span></div>)}
          </div>}
        </div>
      )}

      {activeTab === 'subscription' && (
        <div className="max-w-3xl rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h3 className="mb-2 text-sm font-semibold text-white">Subscription and usage</h3>
          <p className="mb-4 text-xs text-slate-400">Plan limits are enforced by the API. Billing is not connected; no charge or payment is simulated.</p>
          {subscriptionMessage && <p className="mb-3 text-xs text-amber-300">{subscriptionMessage}</p>}
          {subscription ? <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-slate-950 p-3"><div className="text-[10px] uppercase text-slate-400">Plan</div><div className="mt-1 text-sm font-semibold text-white">{subscription.subscription.planKey}</div></div>
              <div className="rounded-lg bg-slate-950 p-3"><div className="text-[10px] uppercase text-slate-400">Status</div><div className="mt-1 text-sm font-semibold text-white">{subscription.subscription.status}</div></div>
              <div className="rounded-lg bg-slate-950 p-3"><div className="text-[10px] uppercase text-slate-400">Trial ends</div><div className="mt-1 text-sm font-semibold text-white">{subscription.subscription.trialEndsAt ? new Date(subscription.subscription.trialEndsAt).toLocaleDateString() : '—'}</div></div>
            </div>
            <div className="mt-4 divide-y divide-slate-800">
              {Object.entries(subscription.usage).map(([key, used]: [string, any]) => { const limit = subscription.entitlements[key]; return <div key={key} className="flex justify-between py-2 text-xs"><span className="text-slate-300">{key.replace(/([A-Z])/g, ' $1')}</span><span className="font-mono text-white">{used}{limit == null ? ' / unlimited' : ` / ${limit}`}</span></div>; })}
            </div>
            {isOrgAdmin && !subscription.subscription.cancelAtPeriodEnd && subscription.subscription.status !== 'CANCELED' && <button onClick={() => void scheduleCancellation()} className="mt-4 rounded-lg border border-rose-500/30 px-3 py-2 text-xs text-rose-300">Schedule cancellation</button>}
            {subscription.billingIntegration !== 'NOT_CONFIGURED' && <p className="mt-3 text-xs text-slate-400">Billing provider: {subscription.subscription.billingProvider}</p>}
          </> : <p className="text-xs text-slate-400">{subscriptionMessage || 'Loading subscription details…'}</p>}
        </div>
      )}
    </div>
  );
};
