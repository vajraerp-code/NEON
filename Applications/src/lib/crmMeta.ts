import { CRMMeta, CRMRow } from './types';
import { todayISO } from './format';

const MARKER = '[[CRM_META_V1]]';

export function defaultCRMMeta(entryType: CRMMeta['entry_type'] = 'COMPLAINT'): CRMMeta {
  return {
    entry_type: entryType,
    complaint_status: 'OPEN',
    complaint_title: '',
    complaint_open_date: todayISO(),
    complaint_solved_date: '',
    solution_notes: '',
    assigned_to: '',
    last_contact_date: '',
  };
}

export function parseCRMNotes(raw?: string | null): { visible: string; meta: CRMMeta } {
  const text = String(raw || '');
  const idx = text.indexOf(MARKER);
  if (idx === -1) {
    return { visible: text.trim(), meta: defaultCRMMeta('LEAD') };
  }
  const visible = text.slice(0, idx).trim();
  const metaStr = text.slice(idx + MARKER.length).trim();
  try {
    const parsed = JSON.parse(metaStr);
    return { visible, meta: { ...defaultCRMMeta('LEAD'), ...(parsed || {}) } };
  } catch {
    return { visible: text.trim(), meta: defaultCRMMeta('LEAD') };
  }
}

export function buildCRMNotes(visible: string, meta: Partial<CRMMeta>): string {
  const cleanMeta: CRMMeta = { ...defaultCRMMeta('COMPLAINT'), ...meta };
  const cleanVisible = String(visible || '').trim();
  return `${cleanVisible}\n\n${MARKER}${JSON.stringify(cleanMeta)}`.trim();
}

export function isCRMClosed(rawNotes?: string | null): boolean {
  const { meta } = parseCRMNotes(rawNotes);
  const st = String(meta.complaint_status || '').trim().toUpperCase();
  return st === 'SOLVED' || st === 'CLOSED';
}

export function buildCRMWhatsAppMessage(row: CRMRow): string {
  const { visible, meta } = parseCRMNotes(row.notes);
  return [
    '🏬 *VAJRA LIGHTS & ELECTRICALS*',
    '🛠️ *COMPLAINT DETAILS*',
    '',
    `👤 Customer: ${row.name || '—'}`,
    `📱 Mobile: ${row.mobile || '—'}`,
    `🏠 Address: ${row.address || '—'}`,
    '',
    `📝 Complaint: ${meta.complaint_title || visible || '—'}`,
    `🧾 Customer Note: ${visible || '—'}`,
    '',
    '- AFTER SOLVING THIS COMPLAINT, PLEASE INFORM US. THANKS! 🙏',
  ].join('\n');
}
