import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Search,
  MessageCircle,
  Phone,
  CheckCircle2,
  Clock,
  RotateCcw,
  Trash2,
  Edit3,
  X,
  Calendar,
  Loader2,
  UserCheck,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { CRMMeta, CRMRow } from '../lib/types';
import {
  buildCRMNotes,
  buildCRMWhatsAppMessage,
  isCRMClosed,
  parseCRMNotes,
} from '../lib/crmMeta';
import { formatINR, formatShortDate, openWhatsApp, todayISO } from '../lib/format';

export const CRMPage: React.FC = () => {
  const { profile } = useAuth();
  const { toast } = useToast();

  const [tab, setTab] = useState<'list' | 'form'>('list');
  const [rows, setRows] = useState<CRMRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [chip, setChip] = useState<'ACTIVE' | 'TODAY' | 'OVERDUE' | 'OPEN' | 'SOLVED'>('ACTIVE');
  const [search, setSearch] = useState('');

  // Detail modal state
  const [selected, setSelected] = useState<CRMRow | null>(null);
  const [custBills, setCustBills] = useState<Record<string, unknown>[]>([]);
  const [followupRemark, setFollowupRemark] = useState('');
  const [followupNextDate, setFollowupNextDate] = useState('');
  const [solutionText, setSolutionText] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Create / Edit Form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingExistingMeta, setEditingExistingMeta] = useState<Partial<CRMMeta> | null>(null);
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [address, setAddress] = useState('');
  const [salesman, setSalesman] = useState(profile?.full_name || '');
  const [assignedTo, setAssignedTo] = useState('');
  const [entryType, setEntryType] = useState<CRMMeta['entry_type']>('COMPLAINT');
  const [priority, setPriority] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [saving, setSaving] = useState(false);

  const loadCRM = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await sb
        .from('crm_customers')
        .select('*')
        .order('id', { ascending: false })
        .limit(400);
      if (error) throw error;
      setRows((data || []) as CRMRow[]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load CRM', 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadCRM();
  }, [loadCRM]);

  const today = todayISO();

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      const closed = isCRMClosed(r.notes);
      const { visible, meta } = parseCRMNotes(r.notes);
      const st = String(meta.complaint_status || 'OPEN').toUpperCase();
      const fDate = r.next_followup_date || '';

      if (chip === 'ACTIVE' && closed) return false;
      if (chip === 'SOLVED' && !closed) return false;
      if (chip === 'TODAY' && (closed || fDate !== today)) return false;
      if (chip === 'OVERDUE' && (closed || !fDate || fDate >= today)) return false;
      if (chip === 'OPEN' && (closed || st !== 'OPEN')) return false;

      if (!q) return true;
      return `${r.name} ${r.mobile} ${r.address || ''} ${meta.complaint_title} ${visible} ${meta.assigned_to}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, chip, search, today]);

  const openDetail = async (row: CRMRow) => {
    setSelected(row);
    setFollowupRemark('');
    setFollowupNextDate(row.next_followup_date || '');
    setSolutionText('');
    setCustBills([]);

    if (row.mobile) {
      const { data } = await sb
        .from('sales_details')
        .select('id, series_code, sales_number, bill_date, invoice_amount')
        .ilike('customer_mobile', `%${row.mobile.replace(/\D/g, '').slice(-10)}%`)
        .order('id', { ascending: false })
        .limit(8);
      setCustBills((data || []) as Record<string, unknown>[]);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setEditingExistingMeta(null);
    setName('');
    setMobile('');
    setAddress('');
    setSalesman(profile?.full_name || '');
    setAssignedTo('');
    setEntryType('COMPLAINT');
    setPriority('MEDIUM');
    setTitle('');
    setDetails('');
    setNextDate('');
  };

  const startEdit = (row: CRMRow) => {
    const { visible, meta } = parseCRMNotes(row.notes);
    setEditingId(row.id);
    setEditingExistingMeta(meta);
    setName(row.name || '');
    setMobile(row.mobile || '');
    setAddress(row.address || '');
    setSalesman(row.salesman || profile?.full_name || '');
    setAssignedTo(meta.assigned_to || '');
    setEntryType(meta.entry_type || 'COMPLAINT');
    setPriority((row.priority as 'HIGH' | 'MEDIUM' | 'LOW') || 'MEDIUM');
    setTitle(meta.complaint_title || '');
    setDetails(visible);
    setNextDate(row.next_followup_date || '');
    setSelected(null);
    setTab('form');
  };

  const handleSaveCRM = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim().toUpperCase();
    const cleanMob = mobile.trim().toUpperCase();
    const cleanTitle = title.trim().toUpperCase();
    if (!cleanName || !cleanMob || !cleanTitle) {
      toast('Name, Mobile, and Subject/Complaint Title are required.', 'error');
      return;
    }

    setSaving(true);
    try {
      const meta: Partial<CRMMeta> = {
        ...(editingExistingMeta || {}),
        entry_type: entryType,
        complaint_title: cleanTitle,
        assigned_to: assignedTo.trim().toUpperCase(),
        complaint_status: editingExistingMeta?.complaint_status || 'OPEN',
        complaint_open_date: editingExistingMeta?.complaint_open_date || todayISO(),
      };

      const payload = {
        name: cleanName,
        mobile: cleanMob,
        salesman: salesman.trim().toUpperCase(),
        address: address.trim().toUpperCase(),
        priority,
        next_followup_date: nextDate || null,
        notes: buildCRMNotes(details.trim().toUpperCase(), meta),
      };

      if (editingId) {
        const { error } = await sb.from('crm_customers').update(payload).eq('id', editingId);
        if (error) throw error;
        toast('CRM record updated!', 'success');
      } else {
        const { error } = await sb.from('crm_customers').insert(payload);
        if (error) throw error;
        toast('New CRM record created!', 'success');
      }

      resetForm();
      setTab('list');
      await loadCRM();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleLogFollowup = async () => {
    if (!selected) return;
    setActionBusy(true);
    try {
      const { visible, meta } = parseCRMNotes(selected.notes);
      const nextNotes = buildCRMNotes(visible, {
        ...meta,
        complaint_status: 'IN PROGRESS',
        solution_notes: (followupRemark.trim() || 'FOLLOW-UP UPDATED').toUpperCase(),
        last_contact_date: todayISO(),
      });
      const { error } = await sb
        .from('crm_customers')
        .update({ next_followup_date: followupNextDate || null, notes: nextNotes })
        .eq('id', selected.id);
      if (error) throw error;
      toast('Follow-up logged!', 'success');
      setSelected(null);
      await loadCRM();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSolve = async () => {
    if (!selected) return;
    setActionBusy(true);
    try {
      const { visible, meta } = parseCRMNotes(selected.notes);
      const nextNotes = buildCRMNotes(visible, {
        ...meta,
        complaint_status: 'SOLVED',
        complaint_solved_date: todayISO(),
        last_contact_date: todayISO(),
        solution_notes: (solutionText.trim() || 'ISSUE SOLVED').toUpperCase(),
      });
      const { error } = await sb
        .from('crm_customers')
        .update({ next_followup_date: null, notes: nextNotes })
        .eq('id', selected.id);
      if (error) throw error;
      toast('Marked as SOLVED!', 'success');
      setSelected(null);
      await loadCRM();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Solve failed', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReopen = async () => {
    if (!selected) return;
    setActionBusy(true);
    try {
      const { visible, meta } = parseCRMNotes(selected.notes);
      const nextNotes = buildCRMNotes(visible, {
        ...meta,
        complaint_status: 'OPEN',
        complaint_solved_date: '',
        last_contact_date: todayISO(),
      });
      const { error } = await sb.from('crm_customers').update({ notes: nextNotes }).eq('id', selected.id);
      if (error) throw error;
      toast('CRM record reopened.', 'info');
      setSelected(null);
      await loadCRM();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Reopen failed', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (row: CRMRow) => {
    if (!window.confirm(`Delete CRM record for ${row.name}?`)) return;
    const { error } = await sb.from('crm_customers').delete().eq('id', row.id);
    if (error) toast(error.message, 'error');
    else {
      toast('CRM record deleted.', 'info');
      setSelected(null);
      await loadCRM();
    }
  };

  const overdueCount = rows.filter((r) => !isCRMClosed(r.notes) && r.next_followup_date && r.next_followup_date < today).length;

  return (
    <div className="space-y-4 animate-in">
      {/* Sub-tabs */}
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-2 gap-1">
        <button
          onClick={() => setTab('list')}
          className={`py-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 ${
            tab === 'list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          CRM List
          {overdueCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px]">{overdueCount}</span>
          )}
        </button>
        <button
          onClick={() => {
            if (tab !== 'form') resetForm();
            setTab('form');
          }}
          className={`py-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 ${
            tab === 'form' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          {editingId ? 'Edit CRM' : 'New CRM Entry'}
        </button>
      </div>

      {tab === 'form' ? (
        <form onSubmit={handleSaveCRM} className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-3.5">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Entry Type</label>
              <select
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as CRMMeta['entry_type'])}
                className="w-full h-10 px-2.5 rounded-xl border border-slate-300 text-xs font-extrabold"
              >
                <option value="COMPLAINT">COMPLAINT</option>
                <option value="LEAD">LEAD</option>
                <option value="ENQUIRY">ENQUIRY</option>
                <option value="SERVICE">SERVICE</option>
                <option value="FOLLOW-UP">FOLLOW-UP</option>
                <option value="REPLACEMENT">REPLACEMENT</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'HIGH' | 'MEDIUM' | 'LOW')}
                className="w-full h-10 px-2.5 rounded-xl border border-slate-300 text-xs font-extrabold"
              >
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Customer Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder="CUSTOMER NAME"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-bold uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Mobile *</label>
              <input
                type="tel"
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                placeholder="10-digit mobile"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-bold"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Subject / Complaint Title *</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value.toUpperCase())}
              placeholder="E.g. WALL LAMP DRIVER ISSUE / CHANDELIER ENQUIRY"
              className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-bold uppercase"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Details / Notes</label>
            <textarea
              rows={3}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Full issue or enquiry notes..."
              className="w-full p-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Next Follow-up</label>
              <input
                type="date"
                value={nextDate}
                onChange={(e) => setNextDate(e.target.value)}
                className="w-full h-10 px-2.5 rounded-xl border border-slate-300 text-xs font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Assigned Staff</label>
              <input
                type="text"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value.toUpperCase())}
                placeholder="TECHNICIAN / STAFF"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold uppercase"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Salesman</label>
              <input
                type="text"
                value={salesman}
                onChange={(e) => setSalesman(e.target.value.toUpperCase())}
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Address / Place</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value.toUpperCase())}
                placeholder="LOCATION"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold uppercase"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full h-12 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {editingId ? 'Update CRM Record' : 'Save CRM Entry'}
          </button>
        </form>
      ) : (
        <div className="space-y-3">
          {/* Search & Chips */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer, mobile, complaint..."
                className="w-full h-10 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'ACTIVE', label: 'Active' },
                  { id: 'OVERDUE', label: `Overdue (${overdueCount})` },
                  { id: 'TODAY', label: 'Today' },
                  { id: 'OPEN', label: 'Open' },
                  { id: 'SOLVED', label: 'Solved' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  onClick={() => setChip(c.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap ${
                    chip === c.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* CRM List */}
          {loading ? (
            <div className="py-12 text-center text-slate-400 text-sm">Loading CRM records...</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
              No CRM entries found.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filtered.map((row) => {
                const { visible, meta } = parseCRMNotes(row.notes);
                const closed = isCRMClosed(row.notes);
                const isOverdue = !closed && !!row.next_followup_date && row.next_followup_date < today;
                return (
                  <div
                    key={row.id}
                    onClick={() => openDetail(row)}
                    className={`bg-white rounded-2xl border p-3.5 shadow-xs cursor-pointer hover:border-blue-300 transition space-y-2 ${
                      isOverdue ? 'border-rose-300 ring-1 ring-rose-100' : 'border-slate-200/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-extrabold">
                            {meta.entry_type}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              closed
                                ? 'bg-emerald-100 text-emerald-700'
                                : meta.complaint_status === 'IN PROGRESS'
                                ? 'bg-sky-100 text-sky-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {meta.complaint_status}
                          </span>
                          {row.priority === 'HIGH' && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-extrabold">
                              HIGH
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-extrabold text-slate-900 mt-1 truncate">{row.name}</div>
                        <div className="text-xs font-semibold text-blue-700 truncate">
                          {meta.complaint_title || visible || 'No title'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openWhatsApp(row.mobile, buildCRMWhatsAppMessage(row));
                        }}
                        className="p-2 rounded-xl bg-emerald-50 text-emerald-700 hover:bg-emerald-100 shrink-0"
                        title="Share on WhatsApp"
                      >
                        <MessageCircle className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1.5 border-t border-slate-100">
                      <span>{row.mobile}</span>
                      {row.next_followup_date && (
                        <span className={`flex items-center gap-1 font-bold ${isOverdue ? 'text-rose-600' : 'text-slate-600'}`}>
                          <Calendar className="w-3 h-3" />
                          {isOverdue ? 'Overdue: ' : 'Next: '}
                          {formatShortDate(row.next_followup_date)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* CRM Full Detail Drawer */}
      {selected && (() => {
        const { visible, meta } = parseCRMNotes(selected.notes);
        const closed = isCRMClosed(selected.notes);
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-white w-full sm:max-w-xl max-h-[92vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in">
              <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-blue-600 uppercase">{meta.entry_type} • {meta.complaint_status}</div>
                  <h3 className="text-base font-black text-slate-900 truncate">{selected.name}</h3>
                  <div className="text-xs text-slate-500">{selected.mobile} {selected.address ? `• ${selected.address}` : ''}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <a href={`tel:${selected.mobile}`} className="p-2 rounded-xl bg-blue-50 text-blue-700">
                    <Phone className="w-4 h-4" />
                  </a>
                  <button
                    onClick={() => openWhatsApp(selected.mobile, buildCRMWhatsAppMessage(selected))}
                    className="p-2 rounded-xl bg-emerald-50 text-emerald-700"
                  >
                    <MessageCircle className="w-4 h-4" />
                  </button>
                  <button onClick={() => startEdit(selected)} className="p-2 rounded-xl bg-slate-200/70 text-slate-700">
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button onClick={() => handleDelete(selected)} className="p-2 rounded-xl bg-rose-50 text-rose-600">
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button onClick={() => setSelected(null)} className="p-2 rounded-xl hover:bg-slate-200 text-slate-600">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1.5 text-xs">
                  <div className="font-extrabold text-sm text-slate-900">{meta.complaint_title || 'Details'}</div>
                  {visible && <div className="text-slate-700 whitespace-pre-wrap">{visible}</div>}
                  <div className="flex flex-wrap gap-3 pt-2 text-[11px] text-slate-500">
                    {meta.assigned_to && <span>Assigned: <strong className="text-slate-800">{meta.assigned_to}</strong></span>}
                    {selected.salesman && <span>Salesman: <strong className="text-slate-800">{selected.salesman}</strong></span>}
                    {meta.complaint_open_date && <span>Opened: {formatShortDate(meta.complaint_open_date)}</span>}
                  </div>
                  {meta.solution_notes && (
                    <div className="pt-2 border-t border-slate-200 text-emerald-800 font-semibold">
                      Latest Update: {meta.solution_notes}
                    </div>
                  )}
                </div>

                {/* Actions: Follow-up / Solve / Reopen */}
                {!closed ? (
                  <div className="space-y-3">
                    <div className="p-3.5 rounded-2xl border border-sky-200 bg-sky-50/50 space-y-2.5">
                      <div className="text-xs font-extrabold text-sky-900 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        Log Follow-up
                      </div>
                      <input
                        type="text"
                        value={followupRemark}
                        onChange={(e) => setFollowupRemark(e.target.value)}
                        placeholder="Follow-up note..."
                        className="w-full h-9 px-3 rounded-xl bg-white border border-sky-200 text-xs"
                      />
                      <div className="flex gap-2">
                        <input
                          type="date"
                          value={followupNextDate}
                          onChange={(e) => setFollowupNextDate(e.target.value)}
                          className="flex-1 h-9 px-2.5 rounded-xl bg-white border border-sky-200 text-xs font-bold"
                        />
                        <button
                          disabled={actionBusy}
                          onClick={handleLogFollowup}
                          className="px-4 h-9 rounded-xl bg-sky-600 text-white text-xs font-extrabold"
                        >
                          Save Follow-up
                        </button>
                      </div>
                    </div>

                    <div className="p-3.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 space-y-2.5">
                      <div className="text-xs font-extrabold text-emerald-900 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Mark Solved
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={solutionText}
                          onChange={(e) => setSolutionText(e.target.value)}
                          placeholder="Solution remark (optional)..."
                          className="flex-1 h-9 px-3 rounded-xl bg-white border border-emerald-200 text-xs"
                        />
                        <button
                          disabled={actionBusy}
                          onClick={handleSolve}
                          className="px-4 h-9 rounded-xl bg-emerald-600 text-white text-xs font-extrabold"
                        >
                          Solve
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    disabled={actionBusy}
                    onClick={handleReopen}
                    className="w-full h-11 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white font-extrabold text-xs flex items-center justify-center gap-2"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Reopen This Record
                  </button>
                )}

                {/* Customer Purchase History */}
                {custBills.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                      Recent Customer Bills
                    </div>
                    {custBills.map((b) => (
                      <div
                        key={String(b.id)}
                        className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-100 flex justify-between text-xs"
                      >
                        <span className="font-bold text-slate-800">
                          {String(b.series_code)}-{String(b.sales_number)} • {formatShortDate(String(b.bill_date))}
                        </span>
                        <span className="font-black text-slate-900">{formatINR(Number(b.invoice_amount || 0))}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
