import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Plus,
  Search,
  Save,
  Trash2,
  Columns3,
  RefreshCw,
  Share2,
  Download,
  Edit3,
  Copy,
  Check,
  X,
  FileText,
  LayoutGrid,
  Table as TableIcon,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';

const PREFIX = 'DIGITAL_FILE_V1::';

interface DFColumn {
  id: string;
  label: string;
  type: 'text' | 'number' | 'date';
}

interface DFRow {
  id: string;
  cells: Record<string, string>;
  updatedAt?: string;
}

interface DFSheetData {
  v: number;
  title: string;
  folder: string;
  columns: DFColumn[];
  rows: DFRow[];
  notes: string;
  updatedBy?: string;
  updatedAt?: string;
}

interface DFSheetRecord {
  dbId: number;
  createdAt?: string;
  data: DFSheetData;
}

const PRESETS: Record<string, { label: string; type: 'text' | 'number' | 'date' }[]> = {
  rates: [
    { label: 'Item Name', type: 'text' },
    { label: 'Brand / Size', type: 'text' },
    { label: 'Rate', type: 'number' },
    { label: 'Wholesale', type: 'number' },
    { label: 'Remarks', type: 'text' },
  ],
  supplier: [
    { label: 'Date', type: 'date' },
    { label: 'Supplier', type: 'text' },
    { label: 'Item', type: 'text' },
    { label: 'Rate', type: 'number' },
    { label: 'GST %', type: 'number' },
    { label: 'Note', type: 'text' },
  ],
  work: [
    { label: 'Date', type: 'date' },
    { label: 'Party Name', type: 'text' },
    { label: 'Details', type: 'text' },
    { label: 'Qty', type: 'number' },
    { label: 'Rate', type: 'number' },
    { label: 'Status', type: 'text' },
  ],
  simple: [
    { label: 'Item / Topic', type: 'text' },
    { label: 'Rate / Value', type: 'text' },
    { label: 'Details', type: 'text' },
  ],
};

function makeId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function inferType(label: string): 'text' | 'number' | 'date' {
  const l = label.toLowerCase();
  if (/\b(date|dt)\b/.test(l)) return 'date';
  if (/\b(rate|price|mrp|wholesale|qty|quantity|amount|total|gst|cost|rs|₹)\b/.test(l)) return 'number';
  return 'text';
}

export const DigitalFilePage: React.FC = () => {
  const { profile } = useAuth();
  const { toast } = useToast();

  const [sheets, setSheets] = useState<DFSheetRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [activeFolder, setActiveFolder] = useState<string>('ALL');
  const [globalQuery, setGlobalQuery] = useState('');
  const [rowFilter, setRowFilter] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // Modals
  const [showNewModal, setShowNewModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newFolder, setNewFolder] = useState('Rates');
  const [newPreset, setNewPreset] = useState('rates');
  const [newColsText, setNewColsText] = useState('Item Name, Brand / Size, Rate, Wholesale, Remarks');
  const [creating, setCreating] = useState(false);

  const [showColModal, setShowColModal] = useState(false);
  const [editColId, setEditColId] = useState<string | null>(null);
  const [colName, setColName] = useState('');
  const [colType, setColType] = useState<'text' | 'number' | 'date'>('text');

  const autoSaveTimer = useRef<number | null>(null);
  const sheetsRef = useRef<DFSheetRecord[]>([]);
  sheetsRef.current = sheets;
  const activeIdRef = useRef<number | null>(null);
  activeIdRef.current = activeId;

  const activeSheet = useMemo(
    () => sheets.find((s) => s.dbId === activeId) || null,
    [sheets, activeId]
  );

  const folders = useMemo(() => {
    const set = new Set(sheets.map((s) => s.data.folder || 'General'));
    return ['ALL', ...Array.from(set).sort()];
  }, [sheets]);

  const visibleSheets = useMemo(
    () => (activeFolder === 'ALL' ? sheets : sheets.filter((s) => (s.data.folder || 'General') === activeFolder)),
    [sheets, activeFolder]
  );

  const loadSheets = useCallback(
    async (selectDbId?: number) => {
      setLoading(true);
      try {
        const { data, error } = await sb
          .from('logins')
          .select('id, created_at, username, password')
          .like('username', `${PREFIX}%`)
          .order('id', { ascending: false })
          .limit(300);

        if (error) throw error;

        const parsed: DFSheetRecord[] = (data || []).map((row: any) => {
          let obj: any = {};
          try {
            obj = JSON.parse(row.password || '{}');
          } catch {
            obj = {};
          }
          const fallbackTitle = String(row.username || '').slice(PREFIX.length) || `Sheet #${row.id}`;
          return {
            dbId: Number(row.id),
            createdAt: row.created_at,
            data: {
              v: 1,
              title: obj.title || fallbackTitle,
              folder: obj.folder || 'General',
              columns:
                Array.isArray(obj.columns) && obj.columns.length
                  ? obj.columns
                  : PRESETS.rates.map((c, idx) => ({ id: `c${idx + 1}`, ...c })),
              rows: Array.isArray(obj.rows) ? obj.rows : [],
              notes: obj.notes || '',
              updatedBy: obj.updatedBy || '',
              updatedAt: obj.updatedAt || row.created_at,
            },
          };
        });

        setSheets(parsed);
        setDirty(false);

        if (selectDbId) {
          setActiveId(selectDbId);
        } else if (!activeIdRef.current || !parsed.some((s) => s.dbId === activeIdRef.current)) {
          setActiveId(parsed.length ? parsed[0].dbId : null);
        }
      } catch (err: any) {
        toast(`Load failed: ${err?.message || err}`, 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    loadSheets();
    return () => {
      if (autoSaveTimer.current) window.clearTimeout(autoSaveTimer.current);
    };
  }, [loadSheets]);

  const persistSheet = useCallback(
    async (targetDbId?: number, silent = false) => {
      const id = targetDbId ?? activeIdRef.current;
      const rec = sheetsRef.current.find((s) => s.dbId === id);
      if (!rec) return;
      if (autoSaveTimer.current) {
        window.clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = null;
      }

      setSaving(true);
      const updatedData: DFSheetData = {
        ...rec.data,
        title: rec.data.title.trim() || `Sheet #${rec.dbId}`,
        updatedBy: profile?.full_name || profile?.email || 'Staff',
        updatedAt: new Date().toISOString(),
      };

      try {
        const { error } = await sb
          .from('logins')
          .update({
            username: `${PREFIX}${updatedData.title}`,
            password: JSON.stringify(updatedData),
          })
          .eq('id', rec.dbId);

        if (error) throw error;

        setSheets((prev) => prev.map((s) => (s.dbId === rec.dbId ? { ...s, data: updatedData } : s)));
        setDirty(false);
        if (!silent) toast('Sheet saved to Neon!', 'success');
      } catch (err: any) {
        if (!silent) toast(`Save failed: ${err?.message || err}`, 'error');
      } finally {
        setSaving(false);
      }
    },
    [profile, toast]
  );

  const mutateActiveSheet = (updater: (data: DFSheetData) => DFSheetData) => {
    const id = activeIdRef.current;
    if (!id) return;
    setSheets((prev) =>
      prev.map((s) => (s.dbId === id ? { ...s, data: updater(s.data) } : s))
    );
    setDirty(true);
    if (autoSaveTimer.current) window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(() => {
      persistSheet(id, true);
    }, 1100);
  };

  const handleSelectSheet = async (dbId: number) => {
    if (dirty && activeId) {
      await persistSheet(activeId, true);
    }
    setActiveId(dbId);
    setRowFilter('');
  };

  const insertNewSheet = async (title: string, folder: string, columns: DFColumn[]) => {
    if (dirty && activeId) await persistSheet(activeId, true);
    setCreating(true);
    try {
      const firstCells: Record<string, string> = {};
      columns.forEach((c) => {
        firstCells[c.id] = c.type === 'date' ? new Date().toISOString().slice(0, 10) : '';
      });
      const payload: DFSheetData = {
        v: 1,
        title: title.trim(),
        folder: folder.trim() || 'General',
        columns,
        rows: [{ id: makeId('r'), cells: firstCells, updatedAt: new Date().toISOString() }],
        notes: '',
        updatedBy: profile?.full_name || profile?.email || 'Staff',
        updatedAt: new Date().toISOString(),
      };

      const { data, error } = await sb
        .from('logins')
        .insert({ username: `${PREFIX}${payload.title}`, password: JSON.stringify(payload) })
        .select('id, created_at')
        .single();

      if (error) throw error;

      const created: DFSheetRecord = { dbId: Number(data.id), createdAt: data.created_at, data: payload };
      setSheets((prev) => [created, ...prev]);
      setActiveFolder('ALL');
      setActiveId(created.dbId);
      setRowFilter('');
      setDirty(false);
      setShowNewModal(false);
      toast(`Created "${payload.title}"`, 'success');
    } catch (err: any) {
      toast(`Create failed: ${err?.message || err}`, 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    const colsRaw = newColsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!title) {
      toast('Enter a sheet name.', 'error');
      return;
    }
    if (!colsRaw.length) {
      toast('Enter at least one column.', 'error');
      return;
    }
    const presetList = PRESETS[newPreset] || [];
    const columns: DFColumn[] = colsRaw.map((label, idx) => {
      const match = presetList.find((p) => p.label.toLowerCase() === label.toLowerCase());
      return { id: makeId(`c${idx}`), label, type: match ? match.type : inferType(label) };
    });
    await insertNewSheet(title, newFolder, columns);
  };

  const handleAddRow = () => {
    if (!activeSheet) return;
    const cells: Record<string, string> = {};
    activeSheet.data.columns.forEach((c) => {
      cells[c.id] = c.type === 'date' ? new Date().toISOString().slice(0, 10) : '';
    });
    mutateActiveSheet((d) => ({
      ...d,
      rows: [{ id: makeId('r'), cells, updatedAt: new Date().toISOString() }, ...d.rows],
    }));
    setRowFilter('');
  };

  const handleCellChange = (rowId: string, colId: string, val: string) => {
    mutateActiveSheet((d) => ({
      ...d,
      rows: d.rows.map((r) =>
        r.id === rowId ? { ...r, cells: { ...r.cells, [colId]: val }, updatedAt: new Date().toISOString() } : r
      ),
    }));
  };

  const handleDuplicateRow = (rowId: string) => {
    mutateActiveSheet((d) => {
      const idx = d.rows.findIndex((r) => r.id === rowId);
      if (idx < 0) return d;
      const copy: DFRow = {
        id: makeId('r'),
        cells: { ...d.rows[idx].cells },
        updatedAt: new Date().toISOString(),
      };
      const next = [...d.rows];
      next.splice(idx + 1, 0, copy);
      return { ...d, rows: next };
    });
  };

  const handleDeleteRow = (rowId: string) => {
    if (!window.confirm('Delete this row?')) return;
    mutateActiveSheet((d) => ({ ...d, rows: d.rows.filter((r) => r.id !== rowId) }));
  };

  const openColumnModal = (col?: DFColumn) => {
    setEditColId(col ? col.id : null);
    setColName(col ? col.label : '');
    setColType(col ? col.type : 'text');
    setShowColModal(true);
  };

  const handleSaveColumn = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = colName.trim();
    if (!cleanLabel) return;
    if (editColId) {
      mutateActiveSheet((d) => ({
        ...d,
        columns: d.columns.map((c) => (c.id === editColId ? { ...c, label: cleanLabel, type: colType } : c)),
      }));
    } else {
      mutateActiveSheet((d) => ({
        ...d,
        columns: [...d.columns, { id: makeId('c'), label: cleanLabel, type: colType }],
      }));
    }
    setShowColModal(false);
  };

  const handleDeleteColumn = (colId: string) => {
    if (!activeSheet) return;
    if (activeSheet.data.columns.length <= 1) {
      toast('Sheet must have at least 1 column.', 'error');
      return;
    }
    const col = activeSheet.data.columns.find((c) => c.id === colId);
    if (!window.confirm(`Delete column "${col?.label || ''}"?`)) return;
    mutateActiveSheet((d) => ({
      ...d,
      columns: d.columns.filter((c) => c.id !== colId),
      rows: d.rows.map((r) => {
        const nextCells = { ...r.cells };
        delete nextCells[colId];
        return { ...r, cells: nextCells };
      }),
    }));
  };

  const handleDeleteSheet = async () => {
    if (!activeSheet) return;
    if (!window.confirm(`Delete entire sheet "${activeSheet.data.title}" (${activeSheet.data.rows.length} rows)?`)) {
      return;
    }
    try {
      const { error } = await sb.from('logins').delete().eq('id', activeSheet.dbId);
      if (error) throw error;
      const remaining = sheets.filter((s) => s.dbId !== activeSheet.dbId);
      setSheets(remaining);
      setActiveId(remaining.length ? remaining[0].dbId : null);
      setDirty(false);
      toast('Sheet deleted.', 'success');
    } catch (err: any) {
      toast(`Delete failed: ${err?.message || err}`, 'error');
    }
  };

  const handleExportCSV = () => {
    if (!activeSheet) return;
    const d = activeSheet.data;
    const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['#', ...d.columns.map((c) => c.label)].map(csvCell).join(','),
      ...d.rows.map((r, i) => [i + 1, ...d.columns.map((c) => r.cells?.[c.id] ?? '')].map(csvCell).join(',')),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${d.title.replace(/[^\w-]+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleShareWhatsApp = () => {
    if (!activeSheet) return;
    const d = activeSheet.data;
    const lines = [`*${d.title}* (${d.folder || 'Digital File'})`, ''];
    d.rows.forEach((r, i) => {
      const parts = d.columns
        .map((c) => {
          const v = String(r.cells?.[c.id] || '').trim();
          return v ? `${c.label}: ${v}` : '';
        })
        .filter(Boolean);
      if (parts.length) lines.push(`${i + 1}. ${parts.join(' | ')}`);
    });
    if (d.notes) lines.push('', `Notes: ${d.notes}`);
    window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener');
  };

  // Global search across all sheets
  const globalMatches = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const out: { dbId: number; sheetTitle: string; line: string }[] = [];
    for (const s of sheets) {
      if (s.data.title.toLowerCase().includes(q)) {
        out.push({ dbId: s.dbId, sheetTitle: s.data.title, line: `Sheet · ${s.data.rows.length} rows (${s.data.folder})` });
      }
      for (const r of s.data.rows) {
        const joined = s.data.columns
          .map((c) => String(r.cells?.[c.id] || '').trim())
          .filter(Boolean)
          .join(' · ');
        if (joined.toLowerCase().includes(q)) {
          out.push({ dbId: s.dbId, sheetTitle: s.data.title, line: joined });
          if (out.length >= 20) return out;
        }
      }
    }
    return out;
  }, [globalQuery, sheets]);

  const filteredRows = useMemo(() => {
    if (!activeSheet) return [];
    const q = rowFilter.trim().toLowerCase();
    if (!q) return activeSheet.data.rows;
    return activeSheet.data.rows.filter((r) =>
      activeSheet.data.columns.some((c) => String(r.cells?.[c.id] || '').toLowerCase().includes(q))
    );
  }, [activeSheet, rowFilter]);

  return (
    <div className="space-y-3 pb-8 animate-in">
      {/* Top Bar: Global Search + New Sheet */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2.5 shadow-xs">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={globalQuery}
              onChange={(e) => setGlobalQuery(e.target.value)}
              placeholder="Search item, rate, note across all sheets..."
              className="w-full h-10 pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white focus:border-blue-500 outline-none"
            />
            {globalQuery && (
              <button
                type="button"
                onClick={() => setGlobalQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setNewTitle('');
              setNewPreset('rates');
              setNewColsText(PRESETS.rates.map((c) => c.label).join(', '));
              setShowNewModal(true);
            }}
            className="h-10 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-extrabold flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Sheet
          </button>
          <button
            type="button"
            onClick={() => loadSheets()}
            className="h-10 w-10 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center shrink-0"
            title="Sync"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Cross-sheet search results */}
        {globalQuery.trim().length >= 2 && (
          <div className="border border-blue-200 bg-blue-50/50 rounded-xl divide-y divide-blue-100 max-h-56 overflow-y-auto">
            {globalMatches.length === 0 ? (
              <div className="p-3 text-xs text-slate-500 text-center">No matching entries in any sheet.</div>
            ) : (
              globalMatches.map((m, i) => (
                <button
                  key={`${m.dbId}_${i}`}
                  type="button"
                  onClick={() => {
                    handleSelectSheet(m.dbId);
                    setRowFilter(globalQuery.trim());
                    setGlobalQuery('');
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-blue-100/60 transition"
                >
                  <div className="text-[10px] font-black uppercase text-blue-700">📄 {m.sheetTitle}</div>
                  <div className="text-xs text-slate-800 truncate">{m.line}</div>
                </button>
              ))
            )}
          </div>
        )}

        {/* Folder Chips */}
        {folders.length > 2 && (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {folders.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setActiveFolder(f)}
                className={`px-3 py-1 rounded-full text-[11px] font-bold whitespace-nowrap transition ${
                  activeFolder === f
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {f === 'ALL' ? `All (${sheets.length})` : f}
              </button>
            ))}
          </div>
        )}

        {/* Sheet Selector Tabs */}
        {visibleSheets.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {visibleSheets.map((s) => {
              const isAct = s.dbId === activeId;
              return (
                <button
                  key={s.dbId}
                  type="button"
                  onClick={() => handleSelectSheet(s.dbId)}
                  className={`px-3 py-2 rounded-xl border text-left shrink-0 transition flex items-center gap-2 ${
                    isAct
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-xs font-extrabold max-w-[150px] truncate">{s.data.title}</span>
                  <span
                    className={`text-[10px] font-black px-1.5 py-0.5 rounded-full ${
                      isAct ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {s.data.rows.length}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Content */}
      {loading && sheets.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center text-sm text-slate-500">
          Loading Digital File sheets...
        </div>
      ) : !activeSheet ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-6 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
            <FolderOpen className="w-7 h-7" />
          </div>
          <div>
            <h2 className="text-base font-black text-slate-900">VAJRA Digital File (ഡിജിറ്റൽ ഫയൽ)</h2>
            <p className="text-xs text-slate-500 mt-1">
              ഷോപ്പിലെ പേപ്പർ A4 ഫയലിന് പകരം ഇഷ്ടമുള്ള കോളങ്ങളോടെ റേറ്റ് ലിസ്റ്റുകളും കുറിപ്പുകളും ഇവിടെ സൂക്ഷിക്കാം.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 text-left">
            <button
              type="button"
              onClick={() =>
                insertNewSheet(
                  'Rate List',
                  'Rates',
                  PRESETS.rates.map((c, i) => ({ id: makeId(`c${i}`), ...c }))
                )
              }
              className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 transition"
            >
              <div className="text-xs font-black text-slate-900">📋 Create Rate List Sheet</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Item Name · Brand / Size · Rate · Wholesale · Remarks</div>
            </button>
            <button
              type="button"
              onClick={() =>
                insertNewSheet(
                  'Supplier Rates',
                  'Suppliers',
                  PRESETS.supplier.map((c, i) => ({ id: makeId(`c${i}`), ...c }))
                )
              }
              className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 transition"
            >
              <div className="text-xs font-black text-slate-900">🚚 Create Supplier Price Sheet</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Date · Supplier · Item · Rate · GST % · Note</div>
            </button>
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              className="p-3.5 rounded-2xl bg-blue-600 text-white text-xs font-extrabold text-center"
            >
              ＋ Create Custom Columns Sheet
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
          {/* Active Sheet Header */}
          <div className="p-4 border-b border-slate-100 bg-slate-50/70 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <input
                type="text"
                value={activeSheet.data.title}
                onChange={(e) => mutateActiveSheet((d) => ({ ...d, title: e.target.value }))}
                className="text-base font-black text-slate-900 bg-transparent border-b border-transparent focus:border-blue-500 outline-none flex-1 min-w-0"
              />
              <span
                className={`text-[10px] font-extrabold px-2.5 py-1 rounded-full shrink-0 ${
                  saving
                    ? 'bg-blue-100 text-blue-700'
                    : dirty
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {saving ? 'Saving...' : dirty ? 'Unsaved' : 'Saved ✓'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleAddRow}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-extrabold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Row
                </button>
                <button
                  type="button"
                  onClick={() => openColumnModal()}
                  className="px-2.5 py-1.5 rounded-xl bg-amber-100 text-amber-800 text-xs font-extrabold flex items-center gap-1"
                >
                  <Columns3 className="w-3.5 h-3.5" /> + Column
                </button>
                <button
                  type="button"
                  onClick={() => persistSheet(activeSheet.dbId, false)}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center gap-1"
                >
                  <Save className="w-3.5 h-3.5" /> Save
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setViewMode(viewMode === 'cards' ? 'table' : 'cards')}
                  className="p-2 rounded-xl bg-white border border-slate-200 text-slate-700"
                  title={viewMode === 'cards' ? 'Switch to Table View' : 'Switch to Card View'}
                >
                  {viewMode === 'cards' ? <TableIcon className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={handleExportCSV}
                  className="p-2 rounded-xl bg-white border border-slate-200 text-slate-700"
                  title="Download Excel CSV"
                >
                  <Download className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleShareWhatsApp}
                  className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700"
                  title="Share on WhatsApp"
                >
                  <Share2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleDeleteSheet}
                  className="p-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-600"
                  title="Delete Sheet"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Columns pill editor */}
            <div className="flex items-center gap-1.5 overflow-x-auto pt-1">
              {activeSheet.data.columns.map((c) => (
                <div
                  key={c.id}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-700 shrink-0"
                >
                  <span>{c.label}</span>
                  <button type="button" onClick={() => openColumnModal(c)} className="text-blue-600 p-0.5">
                    <Edit3 className="w-3 h-3" />
                  </button>
                  {activeSheet.data.columns.length > 1 && (
                    <button type="button" onClick={() => handleDeleteColumn(c.id)} className="text-rose-500 p-0.5">
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Filter within sheet */}
            <input
              type="text"
              value={rowFilter}
              onChange={(e) => setRowFilter(e.target.value)}
              placeholder={`Filter ${activeSheet.data.rows.length} rows in "${activeSheet.data.title}"...`}
              className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs outline-none focus:border-blue-500"
            />
          </div>

          {/* Rows Area */}
          {filteredRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {rowFilter ? 'No matching rows.' : 'No entries yet. Tap "+ Add Row" to start writing.'}
            </div>
          ) : viewMode === 'cards' ? (
            <div className="p-3 space-y-2.5 bg-slate-50/40">
              {filteredRows.map((row, rIdx) => (
                <div
                  key={row.id}
                  className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2 shadow-2xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-black text-slate-400">#{rIdx + 1}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDuplicateRow(row.id)}
                        className="p-1.5 rounded-lg bg-slate-100 text-slate-600"
                        title="Duplicate"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteRow(row.id)}
                        className="p-1.5 rounded-lg bg-rose-50 text-rose-600"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {activeSheet.data.columns.map((c) => (
                      <div key={c.id}>
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase mb-0.5">
                          {c.label}
                          {c.type === 'number' ? ' (₹)' : ''}
                        </label>
                        <input
                          type={c.type === 'date' ? 'date' : 'text'}
                          inputMode={c.type === 'number' ? 'decimal' : 'text'}
                          value={row.cells?.[c.id] ?? ''}
                          onChange={(e) => handleCellChange(row.id, c.id, e.target.value)}
                          placeholder={c.label}
                          className={`w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-blue-500 text-sm outline-none ${
                            c.type === 'number' ? 'font-extrabold text-slate-900' : 'text-slate-800'
                          }`}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse min-w-[540px]">
                <thead>
                  <tr className="bg-blue-50 text-blue-900 text-[11px] font-extrabold">
                    <th className="border border-slate-200 px-2 py-2 w-9 text-center">#</th>
                    {activeSheet.data.columns.map((c) => (
                      <th key={c.id} className="border border-slate-200 px-2.5 py-2 text-left whitespace-nowrap">
                        {c.label}
                      </th>
                    ))}
                    <th className="border border-slate-200 px-2 py-2 w-12 text-center">Del</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row, rIdx) => (
                    <tr key={row.id} className="even:bg-slate-50/50">
                      <td className="border border-slate-200 text-center text-[11px] font-bold text-slate-400">
                        {rIdx + 1}
                      </td>
                      {activeSheet.data.columns.map((c) => (
                        <td key={c.id} className="border border-slate-200 p-0">
                          <input
                            type={c.type === 'date' ? 'date' : 'text'}
                            inputMode={c.type === 'number' ? 'decimal' : 'text'}
                            value={row.cells?.[c.id] ?? ''}
                            onChange={(e) => handleCellChange(row.id, c.id, e.target.value)}
                            className={`w-full px-2.5 py-2 text-xs bg-transparent outline-none focus:bg-amber-50 ${
                              c.type === 'number' ? 'text-right font-bold' : ''
                            }`}
                          />
                        </td>
                      ))}
                      <td className="border border-slate-200 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(row.id)}
                          className="p-1.5 text-rose-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Sheet Notes */}
          <div className="p-3.5 border-t border-dashed border-amber-200 bg-amber-50/60">
            <label className="block text-[11px] font-black text-amber-900 uppercase mb-1">
              📝 Sheet Notes (അധിക കുറിപ്പുകൾ)
            </label>
            <textarea
              value={activeSheet.data.notes || ''}
              onChange={(e) => mutateActiveSheet((d) => ({ ...d, notes: e.target.value }))}
              rows={2}
              placeholder="Extra notes, phone numbers, supplier terms..."
              className="w-full p-2.5 rounded-xl border border-amber-200 bg-white text-xs outline-none focus:border-amber-500"
            />
          </div>
        </div>
      )}

      {/* New Sheet Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-3.5 animate-in"
          >
            <h3 className="text-base font-black text-slate-900">📄 New Digital File Sheet</h3>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Sheet Name</label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Wire Rate List, Supplier Notes"
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Folder / Category</label>
              <input
                type="text"
                value={newFolder}
                onChange={(e) => setNewFolder(e.target.value)}
                placeholder="Rates, Suppliers, Works, General"
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Template</label>
              <select
                value={newPreset}
                onChange={(e) => {
                  const key = e.target.value;
                  setNewPreset(key);
                  if (PRESETS[key]) setNewColsText(PRESETS[key].map((c) => c.label).join(', '));
                }}
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="rates">Rate List (Item, Brand/Size, Rate, Wholesale, Remarks)</option>
                <option value="supplier">Supplier Price Note (Date, Supplier, Item, Rate, GST %, Note)</option>
                <option value="work">Work / Special Order (Date, Party, Details, Qty, Rate, Status)</option>
                <option value="simple">Simple 3-Column (Item, Rate, Details)</option>
                <option value="custom">Custom Columns</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Columns (comma-separated)</label>
              <input
                type="text"
                required
                value={newColsText}
                onChange={(e) => setNewColsText(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="flex-1 h-11 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="flex-1 h-11 rounded-xl bg-blue-600 text-white font-extrabold text-sm"
              >
                {creating ? 'Creating...' : 'Create Sheet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Column Modal */}
      {showColModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveColumn}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-3.5 animate-in"
          >
            <h3 className="text-base font-black text-slate-900">
              {editColId ? '✎ Edit Column' : '➕ Add Column'}
            </h3>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Column Name</label>
              <input
                type="text"
                required
                value={colName}
                onChange={(e) => setColName(e.target.value)}
                placeholder="e.g. MRP, Wholesale, Model, Remarks"
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Column Type</label>
              <select
                value={colType}
                onChange={(e) => setColType(e.target.value as 'text' | 'number' | 'date')}
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="text">Text (പേര് / വിവരങ്ങൾ)</option>
                <option value="number">Number / Rate (₹)</option>
                <option value="date">Date (തീയതി)</option>
              </select>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowColModal(false)}
                className="flex-1 h-11 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 h-11 rounded-xl bg-blue-600 text-white font-extrabold text-sm flex items-center justify-center gap-1"
              >
                <Check className="w-4 h-4" /> Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
