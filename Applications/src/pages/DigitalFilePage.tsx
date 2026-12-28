import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Plus,
  Search,
  Trash2,
  RefreshCw,
  Share2,
  Download,
  X,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Heading,
  AlignLeft,
  Minus,
  ArrowUp,
  ArrowDown,
  Pencil,
  Lock,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';

const PREFIX = 'DIGITAL_FILE_V1::';
const SPINE_COLORS = ['#f59e0b', '#3b82f6', '#10b981', '#ec4899', '#8b5cf6', '#ef4444', '#06b6d4'];

type InkColor = 'black' | 'blue' | 'red' | 'green';
type HighlightColor = '' | 'yellow' | 'green' | 'pink';

interface TableColumn {
  id: string;
  label: string;
  width: number;
}

interface TableRow {
  id: string;
  ink?: InkColor;
  bold?: boolean;
  strike?: boolean;
  hl?: HighlightColor;
  cells: Record<string, string>;
}

type PageBlock =
  | {
      id: string;
      type: 'text';
      ink?: InkColor;
      bold?: boolean;
      hl?: HighlightColor;
      ruled?: boolean;
      text: string;
    }
  | {
      id: string;
      type: 'heading';
      ink?: InkColor;
      text: string;
    }
  | {
      id: string;
      type: 'table';
      columns: TableColumn[];
      rows: TableRow[];
    };

interface A4Page {
  id: string;
  name: string;
  date: string;
  blocks: PageBlock[];
}

interface DigitalFileData {
  v: 3;
  title: string;
  spineColor: string;
  wideMode?: boolean;
  pages: A4Page[];
  updatedBy?: string;
  updatedAt?: string;
}

interface DigitalFileRecord {
  dbId: number;
  createdAt?: string;
  data: DigitalFileData;
}

const uid = (p = 'x') => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const todayStr = () => new Date().toISOString().slice(0, 10);

function makeTextBlock(text = ''): PageBlock {
  return { id: uid('b'), type: 'text', ink: 'black', bold: false, hl: '', ruled: true, text };
}

function makeHeadingBlock(text = ''): PageBlock {
  return { id: uid('b'), type: 'heading', ink: 'black', text };
}

function makeTableRows(cols: TableColumn[], count = 6): TableRow[] {
  return Array.from({ length: count }, () => {
    const cells: Record<string, string> = {};
    cols.forEach((c) => {
      cells[c.id] = '';
    });
    return { id: uid('r'), ink: 'black', bold: false, strike: false, hl: '', cells };
  });
}

function makeTableBlock(colCount = 4, rowCount = 8): PageBlock {
  const columns: TableColumn[] = Array.from({ length: colCount }, (_, i) => ({
    id: uid(`c${i}`),
    label: '',
    width: i === 0 ? 165 : 115,
  }));
  return { id: uid('b'), type: 'table', columns, rows: makeTableRows(columns, rowCount) };
}

function makeBlankPage(pageNum = 1, mode: 'plain' | 'columns' = 'plain', colCount = 4): A4Page {
  return {
    id: uid('pg'),
    name: `Page ${pageNum}`,
    date: todayStr(),
    blocks: mode === 'columns' ? [makeTableBlock(colCount, 10), makeTextBlock('')] : [makeTextBlock('')],
  };
}

function normalizeFile(parsed: any, fallbackTitle: string, fallbackDate?: string, idx = 0): DigitalFileData {
  if (parsed && parsed.v === 3 && Array.isArray(parsed.pages) && parsed.pages.length) {
    const pages: A4Page[] = parsed.pages.map((pg: any, pIdx: number) => ({
      id: pg.id || uid('pg'),
      name: pg.name || `Page ${pIdx + 1}`,
      date: pg.date || todayStr(),
      blocks: Array.isArray(pg.blocks) && pg.blocks.length ? pg.blocks : [makeTextBlock('')],
    }));
    return {
      v: 3,
      title: parsed.title || fallbackTitle,
      spineColor: parsed.spineColor || SPINE_COLORS[idx % SPINE_COLORS.length],
      wideMode: !!parsed.wideMode,
      pages,
      updatedBy: parsed.updatedBy || '',
      updatedAt: parsed.updatedAt || fallbackDate,
    };
  }
  if (parsed && parsed.v === 2 && Array.isArray(parsed.pages) && parsed.pages.length) {
    const pages: A4Page[] = parsed.pages.map((pg: any, pIdx: number) => {
      const blocks: PageBlock[] = [];
      if (Array.isArray(pg.columns) && pg.columns.length) {
        blocks.push({
          id: uid('b'),
          type: 'table',
          columns: pg.columns.map((c: any) => ({ id: c.id || uid('c'), label: c.label || '', width: Number(c.width) || 130 })),
          rows: (pg.rows || []).map((r: any) => ({
            id: r.id || uid('r'),
            ink: r.ink || 'black',
            bold: !!r.bold,
            strike: !!r.strike,
            hl: r.hl || '',
            cells: r.cells || {},
          })),
        });
      }
      if (pg.notes && String(pg.notes).trim()) blocks.push(makeTextBlock(pg.notes));
      if (!blocks.length) blocks.push(makeTextBlock(''));
      return { id: pg.id || uid('pg'), name: pg.name || `Page ${pIdx + 1}`, date: pg.date || todayStr(), blocks };
    });
    return {
      v: 3,
      title: parsed.title || fallbackTitle,
      spineColor: parsed.spineColor || SPINE_COLORS[idx % SPINE_COLORS.length],
      wideMode: !!parsed.wideMode,
      pages,
      updatedBy: parsed.updatedBy || '',
      updatedAt: parsed.updatedAt || fallbackDate,
    };
  }
  const blocks: PageBlock[] = [];
  if (Array.isArray(parsed?.columns) && parsed.columns.length) {
    blocks.push({
      id: uid('b'),
      type: 'table',
      columns: parsed.columns.map((c: any) => ({ id: c.id || uid('c'), label: c.label || '', width: 135 })),
      rows: (parsed.rows || []).map((r: any) => ({
        id: r.id || uid('r'),
        ink: 'black' as const,
        bold: false,
        strike: false,
        hl: '' as const,
        cells: r.cells || {},
      })),
    });
  }
  if (parsed?.notes) blocks.push(makeTextBlock(parsed.notes));
  if (!blocks.length) blocks.push(makeTextBlock(''));
  return {
    v: 3,
    title: parsed?.title || fallbackTitle,
    spineColor: SPINE_COLORS[idx % SPINE_COLORS.length],
    wideMode: false,
    pages: [{ id: uid('pg'), name: 'Page 1', date: todayStr(), blocks }],
    updatedBy: parsed?.updatedBy || '',
    updatedAt: parsed?.updatedAt || fallbackDate,
  };
}

function pageHasContent(page: A4Page): boolean {
  return (page.blocks || []).some((blk) => {
    if (blk.type === 'table') {
      const hasHeaders = (blk.columns || []).some((c) => String(c.label || '').trim() !== '');
      const hasRows = (blk.rows || []).some((r) => Object.values(r.cells || {}).some((v) => String(v || '').trim() !== ''));
      return hasHeaders || hasRows;
    }
    return String(blk.text || '').trim() !== '';
  });
}

export const DigitalFilePage: React.FC = () => {
  const { profile } = useAuth();
  const { toast } = useToast();

  const [files, setFiles] = useState<DigitalFileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeFileId, setActiveFileId] = useState<number | null>(null);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [isEditMode, setIsEditMode] = useState(false); // ALWAYS opens in locked Photo/PDF View Mode!
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showColPicker, setShowColPicker] = useState(false);
  const [showQuickDrawer, setShowQuickDrawer] = useState(false);
  const [viewZoom, setViewZoom] = useState<number>(100); // 100 = Scrollable full-size PDF; 99 = Fit full width
  const [flipAnim, setFlipAnim] = useState<{ dir: 'next' | 'prev'; seq: number; prevTitle: string; prevPageNum: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const autoSaveTimer = useRef<number | null>(null);
  const flipTimerRef = useRef<number | null>(null);
  const a4ScrollRef = useRef<HTMLDivElement | null>(null);
  const filesRef = useRef<DigitalFileRecord[]>([]);
  filesRef.current = files;
  const activeFileIdRef = useRef<number | null>(null);
  activeFileIdRef.current = activeFileId;

  const activeFile = useMemo(
    () => files.find((f) => f.dbId === activeFileId) || null,
    [files, activeFileId]
  );

  const activePage = useMemo(() => {
    if (!activeFile) return null;
    return activeFile.data.pages[activePageIdx] || activeFile.data.pages[0] || null;
  }, [activeFile, activePageIdx]);

  const loadFiles = useCallback(
    async (selectId?: number) => {
      setLoading(true);
      try {
        const { data, error } = await sb
          .from('logins')
          .select('id, created_at, username, password')
          .like('username', `${PREFIX}%`)
          .order('id', { ascending: false })
          .limit(300);

        if (error) throw error;

        const mapped: DigitalFileRecord[] = (data || []).map((row: any, idx: number) => {
          let parsed: any = {};
          try {
            parsed = JSON.parse(row.password || '{}');
          } catch {
            parsed = {};
          }
          const fallbackTitle = String(row.username || '').slice(PREFIX.length) || `File #${row.id}`;
          return {
            dbId: Number(row.id),
            createdAt: row.created_at,
            data: normalizeFile(parsed, fallbackTitle, row.created_at, idx),
          };
        });

        setFiles(mapped);
        setDirty(false);
        if (selectId) {
          setActiveFileId(selectId);
          setActivePageIdx(0);
        } else if (!activeFileIdRef.current || !mapped.some((f) => f.dbId === activeFileIdRef.current)) {
          setActiveFileId(mapped.length ? mapped[0].dbId : null);
          setActivePageIdx(0);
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
    loadFiles();
    return () => {
      if (autoSaveTimer.current) window.clearTimeout(autoSaveTimer.current);
      if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
    };
  }, [loadFiles]);

  const persistFile = useCallback(
    async (targetId?: number, silent = false) => {
      const id = targetId ?? activeFileIdRef.current;
      const rec = filesRef.current.find((f) => f.dbId === id);
      if (!rec) return;
      if (autoSaveTimer.current) {
        window.clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = null;
      }

      setSaving(true);
      const nextData: DigitalFileData = {
        ...rec.data,
        title: rec.data.title.trim() || `File #${rec.dbId}`,
        updatedBy: profile?.full_name || profile?.email || 'Staff',
        updatedAt: new Date().toISOString(),
      };

      try {
        const { error } = await sb
          .from('logins')
          .update({ username: `${PREFIX}${nextData.title}`, password: JSON.stringify(nextData) })
          .eq('id', rec.dbId);
        if (error) throw error;
        setFiles((prev) => prev.map((f) => (f.dbId === rec.dbId ? { ...f, data: nextData } : f)));
        setDirty(false);
        if (!silent) toast('A4 File saved!', 'success');
      } catch (err: any) {
        if (!silent) toast(`Save failed: ${err?.message || err}`, 'error');
      } finally {
        setSaving(false);
      }
    },
    [profile, toast]
  );

  const toggleEditMode = async () => {
    if (isEditMode) {
      if (dirty && activeFileId) await persistFile(activeFileId, true);
      setIsEditMode(false);
      setSelectedBlockId(null);
      setSelectedRowId(null);
      setShowColPicker(false);
      setShowQuickDrawer(false);
    } else {
      setShowQuickDrawer(false);
      setIsEditMode(true);
    }
  };

  const mutateFile = (updater: (d: DigitalFileData) => DigitalFileData) => {
    const id = activeFileIdRef.current;
    if (!id) return;
    setFiles((prev) => prev.map((f) => (f.dbId === id ? { ...f, data: updater(f.data) } : f)));
    setDirty(true);
    if (autoSaveTimer.current) window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(() => {
      persistFile(id, true);
    }, 1000);
  };

  const mutatePage = (updater: (pg: A4Page) => A4Page) => {
    mutateFile((d) => ({
      ...d,
      pages: d.pages.map((pg, idx) => (idx === activePageIdx ? updater(pg) : pg)),
    }));
  };

  const createNewFile = async (mode: 'plain' | 'columns' = 'plain', colCount = 4) => {
    if (dirty && activeFileId) await persistFile(activeFileId, true);
    const title = `File ${files.length + 1}`;
    const payload: DigitalFileData = {
      v: 3,
      title,
      spineColor: SPINE_COLORS[files.length % SPINE_COLORS.length],
      wideMode: false,
      pages: [makeBlankPage(1, mode, colCount)],
      updatedBy: profile?.full_name || profile?.email || 'Staff',
      updatedAt: new Date().toISOString(),
    };
    try {
      const { data, error } = await sb
        .from('logins')
        .insert({ username: `${PREFIX}${title}`, password: JSON.stringify(payload) })
        .select('id, created_at')
        .single();
      if (error) throw error;
      const rec: DigitalFileRecord = { dbId: Number(data.id), createdAt: data.created_at, data: payload };
      setFiles((prev) => [rec, ...prev]);
      setActiveFileId(rec.dbId);
      setActivePageIdx(0);
      setIsEditMode(true);
      setSelectedBlockId(null);
      setSelectedRowId(null);
      setDirty(false);
      toast('Blank A4 file opened for editing!', 'success');
    } catch (err: any) {
      toast(`Create failed: ${err?.message || err}`, 'error');
    }
  };

  const handleOpenFile = async (dbId: number, pageIdx = 0) => {
    if (dirty && activeFileId) await persistFile(activeFileId, true);
    setActiveFileId(dbId);
    setActivePageIdx(pageIdx);
    setSelectedBlockId(null);
    setSelectedRowId(null);
  };

  const flipPage = (delta: number) => {
    if (!activeFile) return;
    const next = activePageIdx + delta;
    if (next < 0 || next >= activeFile.data.pages.length) return;
    const prevPageNum = activePageIdx + 1;
    const dir: 'next' | 'prev' = delta > 0 ? 'next' : 'prev';
    if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
    setFlipAnim({ dir, seq: Date.now(), prevTitle: activeFile.data.title, prevPageNum });
    setActivePageIdx(next);
    setSelectedBlockId(null);
    setSelectedRowId(null);
    if (a4ScrollRef.current) a4ScrollRef.current.scrollLeft = 0;
    flipTimerRef.current = window.setTimeout(() => {
      setFlipAnim(null);
    }, 540);
  };

  const addNewPage = (mode: 'plain' | 'columns' = 'plain', colCount = 4) => {
    if (!activeFile || !isEditMode) return;
    const nextIdx = activeFile.data.pages.length;
    const pg = makeBlankPage(nextIdx + 1, mode, colCount);
    mutateFile((d) => ({ ...d, pages: [...d.pages, pg] }));
    setActivePageIdx(nextIdx);
    setSelectedBlockId(null);
    setSelectedRowId(null);
  };

  const deleteCurrentPage = () => {
    if (!activeFile || activeFile.data.pages.length <= 1) return;
    if (!window.confirm(`Delete "${activePage?.name || `Page ${activePageIdx + 1}`}"?`)) return;
    mutateFile((d) => ({ ...d, pages: d.pages.filter((_, i) => i !== activePageIdx) }));
    setActivePageIdx((prev) => Math.max(0, Math.min(prev, activeFile.data.pages.length - 2)));
  };

  const deleteActiveFile = async () => {
    if (!activeFile) return;
    if (!window.confirm(`Delete entire file "${activeFile.data.title}" (${activeFile.data.pages.length} pages)?`)) return;
    try {
      const { error } = await sb.from('logins').delete().eq('id', activeFile.dbId);
      if (error) throw error;
      const rest = files.filter((f) => f.dbId !== activeFile.dbId);
      setFiles(rest);
      setActiveFileId(rest.length ? rest[0].dbId : null);
      setActivePageIdx(0);
      setIsEditMode(false);
      setDirty(false);
      toast('File deleted.', 'success');
    } catch (err: any) {
      toast(`Delete failed: ${err?.message || err}`, 'error');
    }
  };

  const addBlock = (type: 'text' | 'heading' | 'table', colCount = 4) => {
    const blk =
      type === 'table'
        ? makeTableBlock(colCount, 6)
        : type === 'heading'
        ? makeHeadingBlock('')
        : makeTextBlock('');
    mutatePage((pg) => {
      const next = [...pg.blocks];
      const idx = selectedBlockId ? next.findIndex((b) => b.id === selectedBlockId) : -1;
      if (idx >= 0) next.splice(idx + 1, 0, blk);
      else next.push(blk);
      return { ...pg, blocks: next };
    });
    setSelectedBlockId(blk.id);
    setSelectedRowId(null);
    setShowColPicker(false);
  };

  const moveBlock = (blockId: string, dir: -1 | 1) => {
    mutatePage((pg) => {
      const idx = pg.blocks.findIndex((b) => b.id === blockId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= pg.blocks.length) return pg;
      const next = [...pg.blocks];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...pg, blocks: next };
    });
  };

  const deleteBlock = (blockId: string) => {
    mutatePage((pg) => {
      if (pg.blocks.length <= 1) return { ...pg, blocks: [makeTextBlock('')] };
      return { ...pg, blocks: pg.blocks.filter((b) => b.id !== blockId) };
    });
  };

  const applyStyleToSelection = (patch: { ink?: InkColor; bold?: boolean; hl?: HighlightColor }) => {
    if (!activePage || !activePage.blocks.length) return;
    const targetBlkId = selectedBlockId || activePage.blocks[0].id;
    mutatePage((pg) => ({
      ...pg,
      blocks: pg.blocks.map((b) => {
        if (b.id !== targetBlkId) return b;
        if (b.type === 'table') {
          const targetRow = selectedRowId || b.rows[0]?.id;
          return { ...b, rows: b.rows.map((r) => (r.id === targetRow ? { ...r, ...patch } : r)) };
        }
        return { ...b, ...patch };
      }),
    }));
  };

  const selectedStyle = useMemo(() => {
    if (!activePage || !activePage.blocks.length) return {};
    const blk = activePage.blocks.find((b) => b.id === selectedBlockId) || activePage.blocks[0];
    if (blk.type === 'table') return blk.rows.find((r) => r.id === selectedRowId) || blk.rows[0] || {};
    return blk;
  }, [activePage, selectedBlockId, selectedRowId]);

  const handleExportCSV = () => {
    if (!activeFile || !activePage) return;
    const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [csvCell(`${activeFile.data.title} - ${activePage.name}`)];
    activePage.blocks.forEach((blk) => {
      if (blk.type === 'heading' && blk.text.trim()) lines.push('', csvCell(blk.text.trim()));
      else if (blk.type === 'text' && blk.text.trim()) {
        lines.push('');
        blk.text.split(/\r?\n/).forEach((l) => lines.push(csvCell(l)));
      } else if (blk.type === 'table') {
        lines.push('', ['#', ...blk.columns.map((c, i) => c.label || `Col ${i + 1}`)].map(csvCell).join(','));
        let sn = 0;
        blk.rows.forEach((r) => {
          const vals = blk.columns.map((c) => r.cells?.[c.id] ?? '');
          if (vals.some((v) => String(v).trim() !== '')) {
            sn++;
            lines.push([sn, ...vals].map(csvCell).join(','));
          }
        });
      }
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeFile.data.title}_${activePage.name}.csv`.replace(/[^\w.-]+/g, '_');
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleShareWhatsApp = () => {
    if (!activeFile || !activePage) return;
    const lines = [`*${activeFile.data.title}* — ${activePage.name}`];
    activePage.blocks.forEach((blk) => {
      if (blk.type === 'heading' && blk.text.trim()) lines.push('', `*— ${blk.text.trim()} —*`);
      else if (blk.type === 'text' && blk.text.trim()) lines.push('', blk.text.trim());
      else if (blk.type === 'table') {
        let sn = 0;
        lines.push('');
        blk.rows.forEach((r) => {
          const parts = blk.columns
            .map((c) => {
              const v = String(r.cells?.[c.id] || '').trim();
              if (!v) return '';
              return c.label ? `${c.label}: ${v}` : v;
            })
            .filter(Boolean);
          if (parts.length) {
            sn++;
            lines.push(`${sn}. ${parts.join(' | ')}`);
          }
        });
      }
    });
    window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener');
  };

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const out: { dbId: number; pageIdx: number; blockId: string; meta: string; text: string }[] = [];
    for (const f of files) {
      f.data.pages.forEach((pg, pIdx) => {
        pg.blocks.forEach((blk) => {
          if (out.length >= 20) return;
          if (blk.type === 'table') {
            blk.rows.forEach((r) => {
              if (out.length >= 20) return;
              const txt = blk.columns
                .map((c) => String(r.cells?.[c.id] || '').trim())
                .filter(Boolean)
                .join(' · ');
              if (txt && txt.toLowerCase().includes(q)) {
                out.push({ dbId: f.dbId, pageIdx: pIdx, blockId: blk.id, meta: `${f.data.title} · ${pg.name}`, text: txt });
              }
            });
          } else if (blk.text && blk.text.toLowerCase().includes(q)) {
            out.push({
              dbId: f.dbId,
              pageIdx: pIdx,
              blockId: blk.id,
              meta: `${f.data.title} · ${pg.name}`,
              text: blk.text.slice(0, 100),
            });
          }
        });
      });
    }
    return out;
  }, [searchQuery, files]);

  const inkCls = (ink?: string) =>
    ink === 'blue' ? 'text-blue-700' : ink === 'red' ? 'text-red-700' : ink === 'green' ? 'text-emerald-700' : 'text-slate-900';

  const hlCls = (hl?: string) =>
    hl === 'yellow' ? 'bg-yellow-100' : hl === 'green' ? 'bg-emerald-100' : hl === 'pink' ? 'bg-rose-100' : '';

  const totalPages = activeFile?.data.pages.length || 0;

  return (
    <div className="space-y-2 pb-4 animate-in">
      {/* Top Binder Shelf & Search — SHOWN ONLY IN EDIT MODE (ZERO dark banners in clean View Mode!) */}
      {isEditMode && (
        <div className="bg-slate-900 text-white rounded-2xl p-3 space-y-2.5 shadow-sm">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search item, rate, note..."
                className="w-full h-9 pl-9 pr-8 rounded-xl bg-white/10 border border-white/15 text-xs text-white placeholder:text-slate-400 focus:bg-white focus:text-slate-900 outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={toggleEditMode}
              className="h-9 px-3 rounded-xl text-xs font-black flex items-center gap-1.5 shrink-0 transition bg-emerald-500 text-white"
            >
              <Lock className="w-3.5 h-3.5" /> Lock
            </button>

            <button
              type="button"
              onClick={() => loadFiles()}
              className="h-9 w-9 rounded-xl bg-white/10 text-white flex items-center justify-center shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {searchQuery.trim().length >= 2 && (
            <div className="bg-white text-slate-900 rounded-xl divide-y divide-slate-100 max-h-48 overflow-y-auto shadow-lg">
              {searchHits.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">No matching entry found.</div>
              ) : (
                searchHits.map((h, i) => (
                  <button
                    key={`${h.dbId}_${i}`}
                    type="button"
                    onClick={() => {
                      handleOpenFile(h.dbId, h.pageIdx);
                      setSelectedBlockId(h.blockId);
                      setSearchQuery('');
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-blue-50"
                  >
                    <div className="text-[10px] font-black text-blue-700 uppercase">📂 {h.meta}</div>
                    <div className="text-xs text-slate-800 truncate">{h.text}</div>
                  </button>
                ))
              )}
            </div>
          )}

          {/* File Binder Tabs */}
          {files.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-0.5 items-center">
              {files.map((f) => {
                const act = f.dbId === activeFileId;
                return (
                  <button
                    key={f.dbId}
                    type="button"
                    onClick={() => handleOpenFile(f.dbId, 0)}
                    className={`px-3 py-1.5 rounded-xl shrink-0 flex items-center gap-2 border transition ${
                      act
                        ? 'bg-white text-slate-900 border-white font-black'
                        : 'bg-white/10 text-slate-200 border-white/10 font-bold'
                    }`}
                  >
                    <span className="w-2 h-4 rounded-full" style={{ background: f.data.spineColor || '#f59e0b' }} />
                    <span className="text-xs max-w-[130px] truncate">{f.data.title}</span>
                    <span className="text-[10px] opacity-65">({f.data.pages.length}p)</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => createNewFile('plain')}
                className="px-2.5 py-1.5 rounded-xl bg-amber-500/20 border border-amber-400/50 text-amber-300 text-xs font-black shrink-0"
              >
                ＋ New File
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      {loading && files.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
          Loading Digital File...
        </div>
      ) : !activeFile || !activePage ? (
        <div className="bg-white rounded-2xl border border-slate-300 p-6 text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
            <FolderOpen className="w-7 h-7" />
          </div>
          <div>
            <h2 className="text-base font-black text-slate-900">VAJRA Digital File</h2>
            <p className="text-xs text-slate-500 mt-1">
              ഫയലിൽ ഇതുവരെ A4 പേജുകളൊന്നും ചേർത്തിട്ടില്ല. ആദ്യത്തെ A4 ഷീറ്റ് തുടങ്ങാൻ താഴെ ടാപ്പ് ചെയ്യൂ.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2">
            <button
              type="button"
              onClick={() => createNewFile('plain')}
              className="py-3 rounded-xl bg-blue-600 text-white text-xs font-extrabold"
            >
              ✏️ Create First Blank A4 File
            </button>
            <button
              type="button"
              onClick={() => createNewFile('columns', 4)}
              className="py-3 rounded-xl bg-slate-100 text-slate-800 border border-slate-300 text-xs font-extrabold"
            >
              📏 Create 4-Column A4 File
            </button>
          </div>
        </div>
      ) : !isEditMode ? (
        /* ==================== VIEW-ONLY FULL-SCREEN PDF MODE (ZERO DARK BANNERS, TINY FLOATING EDIT ICON, SMOOTH PAN + 3D PAGE FLIP!) ==================== */
        <div className="space-y-2">
          {/* Optional Compact File/Search Popover (ONLY opens if user taps Files/Search icon in bottom bar) */}
          {showQuickDrawer && (
            <div className="bg-white rounded-2xl border border-slate-300 p-2.5 shadow-lg space-y-2 animate-in">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search item, rate, note..."
                    className="w-full h-8 pl-8 pr-7 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-900 outline-none focus:bg-white focus:border-blue-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => loadFiles()}
                  className="h-8 w-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0"
                  title="Sync"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowQuickDrawer(false)}
                  className="h-8 w-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0"
                  title="Close"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {searchQuery.trim().length >= 2 && (
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-40 overflow-y-auto">
                  {searchHits.length === 0 ? (
                    <div className="p-2.5 text-xs text-slate-500 text-center">No matching entry found.</div>
                  ) : (
                    searchHits.map((h, i) => (
                      <button
                        key={`${h.dbId}_${i}`}
                        type="button"
                        onClick={() => {
                          handleOpenFile(h.dbId, h.pageIdx);
                          setSelectedBlockId(h.blockId);
                          setSearchQuery('');
                          setShowQuickDrawer(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 hover:bg-blue-50"
                      >
                        <div className="text-[10px] font-black text-blue-700 uppercase">📂 {h.meta}</div>
                        <div className="text-xs text-slate-800 truncate">{h.text}</div>
                      </button>
                    ))
                  )}
                </div>
              )}

              {files.length > 0 && (
                <div className="flex gap-1.5 overflow-x-auto pb-0.5 items-center">
                  {files.map((f) => {
                    const act = f.dbId === activeFileId;
                    return (
                      <button
                        key={f.dbId}
                        type="button"
                        onClick={() => {
                          handleOpenFile(f.dbId, 0);
                          setShowQuickDrawer(false);
                        }}
                        className={`px-2.5 py-1 rounded-lg shrink-0 flex items-center gap-1.5 border text-xs transition ${
                          act
                            ? 'bg-slate-900 text-white border-slate-900 font-black'
                            : 'bg-slate-100 text-slate-800 border-slate-200 font-bold'
                        }`}
                      >
                        <span className="w-1.5 h-3.5 rounded-full" style={{ background: f.data.spineColor || '#f59e0b' }} />
                        <span className="max-w-[120px] truncate">{f.data.title}</span>
                        <span className="text-[10px] opacity-70">({f.data.pages.length}p)</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 3D BOOK STAGE + CRISP FULL-SCREEN A4 PDF PAPER */}
          <div className="relative book-flip-stage">
            {/* TINY FLOATING EDIT ICON ONLY (top-right corner of A4 sheet — zero black banner!) */}
            <button
              type="button"
              onClick={toggleEditMode}
              title="Edit Page"
              aria-label="Edit Page"
              className="absolute top-2 right-2 z-20 w-7 h-7 rounded-full bg-amber-400/95 hover:bg-amber-500 active:scale-90 text-slate-950 shadow-md border border-amber-500/40 flex items-center justify-center transition"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>

            {/* Realistic 3D Turning Page Leaf Overlay during Prev / Next flip */}
            {flipAnim && (
              <div
                key={`leaf_${flipAnim.seq}`}
                className={`pointer-events-none absolute inset-0 z-10 rounded-md overflow-hidden border border-slate-300 ${
                  flipAnim.dir === 'next' ? 'book-leaf-next' : 'book-leaf-prev'
                }`}
                style={{
                  background:
                    'linear-gradient(90deg, #e2e8f0 0%, #ffffff 7%, #fefefe 68%, #f1f5f9 92%, #cbd5e1 100%)',
                }}
              >
                <div className="absolute left-4 top-0 bottom-0 w-[1.5px] bg-red-400/50" />
                <div className="pl-7 pr-4 py-4 opacity-55">
                  <div className="text-sm font-black text-slate-700 border-b border-slate-300 pb-1.5">
                    {flipAnim.prevTitle} · Page {flipAnim.prevPageNum}
                  </div>
                  <div className="mt-4 space-y-3">
                    {Array.from({ length: 12 }).map((_, idx) => (
                      <div key={idx} className="h-2.5 rounded bg-slate-200/70" style={{ width: `${72 + ((idx * 13) % 25)}%` }} />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Cast shadow sweeping off the newly revealed page */}
            {flipAnim && (
              <div
                key={`shadow_${flipAnim.seq}`}
                className="pointer-events-none absolute inset-0 z-[5] rounded-md book-shadow-sweep"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(15,23,42,0.28) 0%, rgba(15,23,42,0.12) 32%, rgba(15,23,42,0) 75%)',
                }}
              />
            )}

            {/* SCROLLABLE FULL-SCREEN WHITE A4 PAPER (smooth horizontal + vertical pan, NEVER hijacks page flip!) */}
            <div
              ref={a4ScrollRef}
              key={`page_${activeFile.dbId}_${activePageIdx}_${flipAnim?.seq || 0}`}
              className={`overflow-x-auto rounded-md shadow-xl border border-slate-400 a4-sheet-surface ${
                flipAnim ? 'book-page-reveal' : ''
              }`}
              style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-x pan-y' }}
            >
              <div
                style={{
                  width: viewZoom === 99 ? '100%' : undefined,
                  minWidth:
                    viewZoom === 99
                      ? '100%'
                      : `${Math.max(
                          100,
                          Math.round(
                            (Math.max(
                              360,
                              ...activePage.blocks.map((b) =>
                                b.type === 'table'
                                  ? b.columns.reduce((s, c) => s + Math.min(160, Math.max(82, Number(c.width) || 105)), 38)
                                  : 360
                              )
                            ) *
                              viewZoom) /
                              100
                          )
                        )}px`,
                }}
                className="a4-sheet-surface relative pl-6 pr-3 py-3.5 min-h-[72vh] flex flex-col gap-3 select-text"
              >
                <div className="absolute left-4 top-0 bottom-0 w-[1.5px] bg-red-400/45 pointer-events-none" />

                <div className="flex items-end justify-between gap-2 border-b-2 border-slate-900 pb-2 pr-9">
                  <div className="min-w-0">
                    <div className="text-base font-black text-slate-900 leading-tight">{activeFile.data.title}</div>
                    {activePage.name && <div className="text-xs font-bold text-slate-500 mt-0.5">{activePage.name}</div>}
                  </div>
                  <div className="text-right shrink-0 text-[10px] font-extrabold text-slate-600">
                    <div>{activePage.date}</div>
                    <div className="text-slate-400 mt-0.5">
                      PAGE {activePageIdx + 1} / {totalPages}
                    </div>
                  </div>
                </div>

                {pageHasContent(activePage) ? (
                  <div className="space-y-3 flex-1">
                    {activePage.blocks.map((blk) => {
                      if (blk.type === 'heading') {
                        if (!blk.text.trim()) return null;
                        return (
                          <div
                            key={blk.id}
                            className={`text-sm font-black uppercase border-b-2 border-slate-800 bg-slate-50 px-2 py-1 ${inkCls(
                              blk.ink
                            )}`}
                          >
                            {blk.text}
                          </div>
                        );
                      }
                      if (blk.type === 'table') {
                        let lastFilled = -1;
                        blk.rows.forEach((r, idx) => {
                          if (blk.columns.some((c) => String(r.cells?.[c.id] || '').trim() !== '')) lastFilled = idx;
                        });
                        const hasHeaders = blk.columns.some((c) => String(c.label || '').trim() !== '');
                        if (!hasHeaders && lastFilled < 0) return null;
                        const visibleRows = lastFilled >= 0 ? blk.rows.slice(0, lastFilled + 1) : [];
                        const isFit = viewZoom === 99;
                        const totalColW = blk.columns.reduce((sum, c) => sum + (Number(c.width) || 110), 0) || 1;
                        return (
                          <div key={blk.id} className="w-full">
                            <table className={`w-full ${isFit ? 'table-fixed' : ''} border-collapse border-[1.5px] border-slate-900 bg-white`}>
                              {hasHeaders && (
                                <thead>
                                  <tr className="bg-slate-100 border-b-2 border-slate-900">
                                    <th
                                      style={{ width: isFit ? '22px' : '30px' }}
                                      className="border border-slate-600 py-1.5 text-center text-[10px] font-black"
                                    >
                                      #
                                    </th>
                                    {blk.columns.map((c) => {
                                      const pct = ((Number(c.width) || 110) / totalColW) * 100;
                                      const pxW = Math.min(170, Math.max(82, Number(c.width) || 105));
                                      return (
                                        <th
                                          key={c.id}
                                          style={isFit ? { width: `${pct.toFixed(2)}%` } : { minWidth: `${pxW}px` }}
                                          className={`border border-slate-600 text-left font-black text-slate-900 break-words leading-tight ${
                                            isFit ? 'px-1 py-1 text-[9.5px]' : 'px-2 py-1.5 text-xs'
                                          }`}
                                        >
                                          {c.label}
                                        </th>
                                      );
                                    })}
                                  </tr>
                                </thead>
                              )}
                              <tbody>
                                {visibleRows.map((r, rIdx) => (
                                  <tr key={r.id} className={hlCls(r.hl)}>
                                    <td
                                      style={{ width: isFit ? '22px' : '30px' }}
                                      className="border border-slate-500 text-center text-[10px] font-bold text-slate-500 bg-slate-50 py-1.5"
                                    >
                                      {rIdx + 1}
                                    </td>
                                    {blk.columns.map((c) => (
                                      <td
                                        key={c.id}
                                        className={`border border-slate-500 break-words leading-snug ${
                                          isFit ? 'px-1 py-1 text-[10px]' : 'px-2 py-1.5 text-xs'
                                        } ${inkCls(r.ink)} ${r.bold ? 'font-extrabold' : ''} ${
                                          r.strike ? 'line-through opacity-60' : ''
                                        }`}
                                      >
                                        {r.cells?.[c.id] || ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      }
                      if (!blk.text.trim()) return null;
                      return (
                        <div
                          key={blk.id}
                          style={{
                            backgroundImage:
                              blk.ruled === false
                                ? 'none'
                                : 'repeating-linear-gradient(transparent, transparent 25px, #e2e8f0 26px)',
                            lineHeight: '26px',
                          }}
                          className={`px-1.5 py-0.5 text-sm whitespace-pre-wrap break-words rounded ${inkCls(
                            blk.ink
                          )} ${blk.bold ? 'font-extrabold' : ''} ${hlCls(blk.hl)}`}
                        >
                          {blk.text}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-center text-slate-400 py-14 gap-2">
                    <div className="text-3xl">📄</div>
                    <div className="text-xs font-bold">Blank A4 Page</div>
                    <div className="text-[11px]">
                      Tap the small <b>✏️</b> icon at the top right to write or draw columns.
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Slim Minimal Bottom PDF Pager (Prev | Page X/Y + Fit + Files/Search | Next) */}
          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={activePageIdx <= 0}
              onClick={() => flipPage(-1)}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-800 text-xs font-extrabold disabled:opacity-35 active:scale-95 flex items-center gap-0.5 shadow-xs transition"
            >
              <ChevronLeft className="w-4 h-4" /> Prev
            </button>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-black text-slate-700 px-1">
                {activePageIdx + 1} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setViewZoom((z) => (z === 99 ? 100 : 99))}
                className="px-2 py-1 rounded-lg bg-slate-200/90 text-slate-800 text-[10px] font-extrabold active:scale-95 transition"
                title="Toggle Fit Width vs Scrollable PDF Size"
              >
                {viewZoom === 99 ? 'Zoom' : 'Fit'}
              </button>
              <button
                type="button"
                onClick={() => setShowQuickDrawer((v) => !v)}
                className={`p-1.5 rounded-lg border text-xs transition ${
                  showQuickDrawer
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
                title="Files & Search"
                aria-label="Files and Search"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              type="button"
              disabled={activePageIdx >= totalPages - 1}
              onClick={() => flipPage(1)}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-800 text-xs font-extrabold disabled:opacity-35 active:scale-95 flex items-center gap-0.5 shadow-xs transition"
            >
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : (
        /* ==================== UNLOCKED EDIT MODE ==================== */
        <div className="space-y-2.5">
          <div className="bg-white rounded-2xl border-2 border-amber-400 p-2.5 space-y-2 shadow-sm">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center gap-1 bg-slate-900 text-white p-1 rounded-xl">
                <button
                  type="button"
                  disabled={activePageIdx <= 0}
                  onClick={() => flipPage(-1)}
                  className="px-2 py-1 rounded-lg bg-white/15 disabled:opacity-35 text-xs font-extrabold flex items-center"
                >
                  <ChevronLeft className="w-4 h-4" /> Prev
                </button>
                <span className="px-2 text-xs font-black">
                  Page {activePageIdx + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={activePageIdx >= totalPages - 1}
                  onClick={() => flipPage(1)}
                  className="px-2 py-1 rounded-lg bg-white/15 disabled:opacity-35 text-xs font-extrabold flex items-center"
                >
                  Next <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => addNewPage('plain')}
                  className="px-2.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 text-[11px] font-black"
                >
                  ＋ Blank A4 Page
                </button>
                <span
                  className={`text-[10px] font-extrabold px-2 py-1 rounded-full ${
                    saving
                      ? 'bg-blue-100 text-blue-700'
                      : dirty
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  {saving ? 'Saving' : dirty ? 'Unsaved' : 'Saved ✓'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-1.5 flex-wrap pt-1.5 border-t border-slate-100">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => addBlock('text')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-800 text-[11px] font-extrabold flex items-center gap-1"
                >
                  <AlignLeft className="w-3.5 h-3.5" /> + Plain Text
                </button>
                <button
                  type="button"
                  onClick={() => setShowColPicker(!showColPicker)}
                  className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-[11px] font-extrabold flex items-center gap-1"
                >
                  <Columns3 className="w-3.5 h-3.5" /> + Draw Columns
                </button>
                <button
                  type="button"
                  onClick={() => addBlock('heading')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-800 text-[11px] font-extrabold flex items-center gap-1"
                >
                  <Heading className="w-3.5 h-3.5" /> H
                </button>
                <button
                  type="button"
                  onClick={toggleEditMode}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-extrabold flex items-center gap-1"
                >
                  <Lock className="w-3.5 h-3.5" /> Save &amp; Lock
                </button>
              </div>

              <div className="flex items-center gap-1">
                {(['black', 'blue', 'red', 'green'] as const).map((ink) => (
                  <button
                    key={ink}
                    type="button"
                    onClick={() => applyStyleToSelection({ ink })}
                    className={`w-5 h-5 rounded-full border-2 ${
                      ((selectedStyle as any)?.ink || 'black') === ink ? 'border-slate-900 scale-110' : 'border-slate-300'
                    }`}
                    style={{
                      background:
                        ink === 'black' ? '#0f172a' : ink === 'blue' ? '#1d4ed8' : ink === 'red' ? '#dc2626' : '#15803d',
                    }}
                  />
                ))}
                <button
                  type="button"
                  onClick={() =>
                    applyStyleToSelection({
                      hl: (selectedStyle as any)?.hl === 'yellow' ? '' : 'yellow',
                    })
                  }
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-black border ${
                    (selectedStyle as any)?.hl === 'yellow'
                      ? 'bg-yellow-300 border-amber-500'
                      : 'bg-yellow-100 border-yellow-300'
                  }`}
                >
                  HL
                </button>
                <button type="button" onClick={handleExportCSV} className="p-1.5 rounded-lg bg-slate-100 text-slate-700" title="Excel CSV">
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={handleShareWhatsApp} className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700" title="Share WhatsApp">
                  <Share2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={deleteActiveFile} className="p-1.5 rounded-lg bg-rose-50 text-rose-600" title="Delete File">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {showColPicker && (
              <div className="flex items-center gap-1.5 flex-wrap bg-blue-50 border border-blue-200 rounded-xl p-2">
                <span className="text-[11px] font-black text-blue-900">How many columns?</span>
                {[2, 3, 4, 5, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => addBlock('table', n)}
                    className="px-2.5 py-1 rounded-lg bg-white border border-blue-300 text-blue-700 text-xs font-extrabold"
                  >
                    {n} Col
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* EDITABLE WHITE A4 SHEET */}
          <div className="bg-white border border-slate-400 rounded-md shadow-md relative pl-7 pr-3 py-4 min-h-[540px] flex flex-col gap-3">
            <div className="absolute left-5 top-0 bottom-0 w-[1.5px] bg-red-400/50 pointer-events-none" />

            <div className="flex items-end justify-between gap-2 border-b-2 border-slate-900 pb-2">
              <div className="flex-1 min-w-0">
                <input
                  type="text"
                  value={activeFile.data.title}
                  onChange={(e) => mutateFile((d) => ({ ...d, title: e.target.value }))}
                  placeholder="File Title..."
                  className="w-full text-base font-black text-slate-900 bg-transparent outline-none"
                />
                <input
                  type="text"
                  value={activePage.name}
                  onChange={(e) => mutatePage((pg) => ({ ...pg, name: e.target.value }))}
                  placeholder="Page Name..."
                  className="w-full text-xs font-semibold text-slate-500 bg-transparent outline-none"
                />
              </div>
              <div className="text-right shrink-0">
                <input
                  type="date"
                  value={activePage.date}
                  onChange={(e) => mutatePage((pg) => ({ ...pg, date: e.target.value }))}
                  className="text-[11px] font-bold text-slate-700 border-b border-slate-300 bg-transparent outline-none"
                />
                <div className="text-[10px] font-black text-slate-400 mt-0.5">
                  PAGE {activePageIdx + 1} / {totalPages}
                </div>
              </div>
            </div>

            <div className="space-y-3 flex-1">
              {activePage.blocks.map((blk, bIdx) => (
                <div
                  key={blk.id}
                  onClick={() => setSelectedBlockId(blk.id)}
                  className={`relative rounded-lg ${selectedBlockId === blk.id ? 'ring-1 ring-blue-300' : ''}`}
                >
                  <div className="flex justify-end gap-1 mb-0.5">
                    {bIdx > 0 && (
                      <button type="button" onClick={() => moveBlock(blk.id, -1)} className="p-0.5 text-slate-400">
                        <ArrowUp className="w-3 h-3" />
                      </button>
                    )}
                    {bIdx < activePage.blocks.length - 1 && (
                      <button type="button" onClick={() => moveBlock(blk.id, 1)} className="p-0.5 text-slate-400">
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    )}
                    <button type="button" onClick={() => deleteBlock(blk.id)} className="p-0.5 text-rose-400">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {blk.type === 'heading' ? (
                    <input
                      type="text"
                      value={blk.text}
                      onFocus={() => {
                        setSelectedBlockId(blk.id);
                        setSelectedRowId(null);
                      }}
                      onChange={(e) =>
                        mutatePage((pg) => ({
                          ...pg,
                          blocks: pg.blocks.map((b) =>
                            b.id === blk.id && b.type === 'heading' ? { ...b, text: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="WRITE HEADING HERE..."
                      className={`w-full px-2 py-1.5 text-sm font-black uppercase bg-slate-50 border-b-2 border-slate-700 outline-none ${inkCls(
                        blk.ink
                      )}`}
                    />
                  ) : blk.type === 'table' ? (
                    <div>
                      <div className="overflow-x-auto">
                        <table className="border-collapse border-[1.5px] border-slate-900 bg-white w-full">
                          <thead>
                            <tr className="bg-slate-50 border-b-2 border-slate-900">
                              <th className="border border-slate-500 w-7 text-center text-[10px] text-slate-500">#</th>
                              {blk.columns.map((c, ci) => (
                                <th key={c.id} style={{ minWidth: `${c.width || 120}px` }} className="border border-slate-500 p-0">
                                  <div className="flex items-center">
                                    <input
                                      type="text"
                                      value={c.label}
                                      onChange={(e) =>
                                        mutatePage((pg) => ({
                                          ...pg,
                                          blocks: pg.blocks.map((b) =>
                                            b.id === blk.id && b.type === 'table'
                                              ? {
                                                  ...b,
                                                  columns: b.columns.map((col) =>
                                                    col.id === c.id ? { ...col, label: e.target.value } : col
                                                  ),
                                                }
                                              : b
                                          ),
                                        }))
                                      }
                                      placeholder={`Col ${ci + 1}`}
                                      className="w-full px-2 py-1.5 text-xs font-black bg-transparent outline-none focus:bg-blue-50"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        mutatePage((pg) => ({
                                          ...pg,
                                          blocks: pg.blocks.map((b) =>
                                            b.id === blk.id && b.type === 'table'
                                              ? {
                                                  ...b,
                                                  columns: b.columns.map((col) =>
                                                    col.id === c.id ? { ...col, width: Math.max(75, (col.width || 120) - 25) } : col
                                                  ),
                                                }
                                              : b
                                          ),
                                        }))
                                      }
                                      className="px-0.5 text-slate-400"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        mutatePage((pg) => ({
                                          ...pg,
                                          blocks: pg.blocks.map((b) =>
                                            b.id === blk.id && b.type === 'table'
                                              ? {
                                                  ...b,
                                                  columns: b.columns.map((col) =>
                                                    col.id === c.id ? { ...col, width: Math.min(340, (col.width || 120) + 25) } : col
                                                  ),
                                                }
                                              : b
                                          ),
                                        }))
                                      }
                                      className="px-0.5 text-slate-500"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                    {blk.columns.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          mutatePage((pg) => ({
                                            ...pg,
                                            blocks: pg.blocks.map((b) =>
                                              b.id === blk.id && b.type === 'table'
                                                ? { ...b, columns: b.columns.filter((col) => col.id !== c.id) }
                                                : b
                                            ),
                                          }))
                                        }
                                        className="px-0.5 text-rose-500"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </th>
                              ))}
                              <th
                                onClick={() => {
                                  const nc: TableColumn = { id: uid('c'), label: '', width: 120 };
                                  mutatePage((pg) => ({
                                    ...pg,
                                    blocks: pg.blocks.map((b) =>
                                      b.id === blk.id && b.type === 'table'
                                        ? {
                                            ...b,
                                            columns: [...b.columns, nc],
                                            rows: b.rows.map((r) => ({ ...r, cells: { ...r.cells, [nc.id]: '' } })),
                                          }
                                        : b
                                    ),
                                  }));
                                }}
                                className="border border-slate-500 w-8 bg-amber-100 text-amber-900 font-black text-center cursor-pointer"
                              >
                                ＋
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {blk.rows.map((r, rIdx) => (
                              <tr key={r.id} className={hlCls(r.hl)}>
                                <td className="border border-slate-400 text-center text-[10px] text-slate-400 bg-slate-50">
                                  {rIdx + 1}
                                </td>
                                {blk.columns.map((c) => (
                                  <td key={c.id} className="border border-slate-400 p-0">
                                    <input
                                      type="text"
                                      value={r.cells?.[c.id] ?? ''}
                                      onFocus={() => {
                                        setSelectedBlockId(blk.id);
                                        setSelectedRowId(r.id);
                                      }}
                                      onChange={(e) =>
                                        mutatePage((pg) => ({
                                          ...pg,
                                          blocks: pg.blocks.map((b) =>
                                            b.id === blk.id && b.type === 'table'
                                              ? {
                                                  ...b,
                                                  rows: b.rows.map((row) =>
                                                    row.id === r.id ? { ...row, cells: { ...row.cells, [c.id]: e.target.value } } : row
                                                  ),
                                                }
                                              : b
                                          ),
                                        }))
                                      }
                                      className={`w-full px-2 py-1.5 text-xs bg-transparent outline-none focus:bg-blue-50/70 ${inkCls(
                                        r.ink
                                      )} ${r.bold ? 'font-extrabold' : ''}`}
                                    />
                                  </td>
                                ))}
                                <td className="border border-slate-400 text-center bg-slate-50">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      mutatePage((pg) => ({
                                        ...pg,
                                        blocks: pg.blocks.map((b) =>
                                          b.id === blk.id && b.type === 'table'
                                            ? {
                                                ...b,
                                                rows:
                                                  b.rows.length > 1
                                                    ? b.rows.filter((row) => row.id !== r.id)
                                                    : b.rows.map((row) => ({ ...row, cells: {} })),
                                              }
                                            : b
                                        ),
                                      }))
                                    }
                                    className="text-slate-400 p-0.5"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="flex gap-2 mt-1">
                        <button
                          type="button"
                          onClick={() =>
                            mutatePage((pg) => ({
                              ...pg,
                              blocks: pg.blocks.map((b) =>
                                b.id === blk.id && b.type === 'table'
                                  ? { ...b, rows: [...b.rows, ...makeTableRows(b.columns, 5)] }
                                  : b
                              ),
                            }))
                          }
                          className="px-2 py-1 rounded-md bg-slate-100 text-[10px] font-extrabold text-slate-700"
                        >
                          ＋ 5 Rows
                        </button>
                      </div>
                    </div>
                  ) : (
                    <textarea
                      value={blk.text}
                      rows={5}
                      onFocus={() => {
                        setSelectedBlockId(blk.id);
                        setSelectedRowId(null);
                      }}
                      onChange={(e) =>
                        mutatePage((pg) => ({
                          ...pg,
                          blocks: pg.blocks.map((b) =>
                            b.id === blk.id && b.type === 'text' ? { ...b, text: e.target.value } : b
                          ),
                        }))
                      }
                      placeholder="ഇവിടെ കോളം ഇല്ലാതെ സ്വതന്ത്രമായി എഴുതാം..."
                      style={{
                        backgroundImage:
                          blk.ruled === false ? 'none' : 'repeating-linear-gradient(transparent, transparent 25px, #e2e8f0 26px)',
                        lineHeight: '26px',
                      }}
                      className={`w-full px-2 py-1 text-sm outline-none resize-y rounded ${inkCls(blk.ink)} ${
                        blk.bold ? 'font-extrabold' : ''
                      } ${hlCls(blk.hl)}`}
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-dashed border-slate-300 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => addBlock('text')}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-extrabold"
                >
                  📝 ＋ Plain Text
                </button>
                <button
                  type="button"
                  onClick={() => addBlock('table', 4)}
                  className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-extrabold"
                >
                  📏 ＋ Draw Columns
                </button>
              </div>
              {totalPages > 1 && (
                <button type="button" onClick={deleteCurrentPage} className="text-[11px] font-bold text-rose-500">
                  Delete Page
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={activePageIdx <= 0}
              onClick={() => flipPage(-1)}
              className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 text-xs font-extrabold disabled:opacity-40 flex items-center gap-1"
            >
              <ChevronLeft className="w-4 h-4" /> Prev Page
            </button>
            <button
              type="button"
              onClick={toggleEditMode}
              className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black flex items-center gap-1"
            >
              <Lock className="w-3.5 h-3.5" /> Save &amp; Lock
            </button>
            {activePageIdx < totalPages - 1 ? (
              <button
                type="button"
                onClick={() => flipPage(1)}
                className="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-extrabold flex items-center gap-1"
              >
                Next Page <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => addNewPage('plain')}
                className="px-3.5 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-black flex items-center gap-1"
              >
                ＋ Blank A4 <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
