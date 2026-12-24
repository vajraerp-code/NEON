import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PrintableDocument } from '../components/BillPrintModal';
import { formatINR, formatShortDate, formatWhatsAppPhone, normalizeMobile10, openWhatsApp } from './format';

export const SHOP_INFO = {
  hoLine: '(H.O: SN.TRADERS, KATTAKADA, TRIVANDRUM-72)',
  address: 'KAITHAKONAM, KATTAKADA, TRIVANDRUM-72',
  phones: 'PH: 8606808063, 9495160771',
  email: 'Email: vajralightsandelectricals.sha@gmail.com',
  state: 'STATE: KERALA [32]',
  gstin: 'GSTIN: 32APBPN5593H1ZT',
  bankAc: '15490200002687',
  bankIfsc: 'FDRL0001549',
  upiId: 'q137103198@ybl',
  terms: [
    'Goods once sold will not be taken back or exchanged without original bill.',
    'All branded items are covered under manufacturer warranty.',
    'All disputes are subject to Trivandrum Jurisdiction. Computer Generated Invoice.',
  ],
};

export interface GstSlabRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  gstTotal: number;
  grossTotal: number;
}

export interface BillTaxSummary {
  isInterState: boolean;
  slabs: GstSlabRow[];
  totalTaxable: number;
  totalGst: number;
  calculatedGross: number;
  roundOff: number;
}

export function getPreGstUnitRate(it: PrintableDocument['items'][number]): number {
  const gstRate = Number(it.gst_percent || 0);
  const gstMult = 1 + gstRate / 100;
  const disc = Number(it.discount_percent || 0);

  let basePrice = Number(it.price);
  if (!Number.isFinite(basePrice) || basePrice <= 0) {
    const spGst = Number(it.price_gst || 0);
    basePrice = gstMult > 0 ? spGst / gstMult : spGst;
  }

  let discountedBase = basePrice * (1 - disc / 100);
  const actualIncl = Number(it.price_gst || 0);
  if (actualIncl > 0 && Math.abs(discountedBase * gstMult - actualIncl) > 0.05) {
    discountedBase = gstMult > 0 ? actualIncl / gstMult : actualIncl;
  }
  return discountedBase;
}

export function computeBillTaxSummary(doc: PrintableDocument): BillTaxSummary {
  const custGst = String(doc.customerGst || '').trim().toUpperCase();
  const isInterState = /^\d{2}/.test(custGst) && custGst.slice(0, 2) !== '32';
  const map = new Map<number, { taxable: number; gst: number }>();

  let totalTaxable = 0;
  let totalGst = 0;

  for (const it of doc.items) {
    const qty = Number(it.quantity || 0);
    const gstRate = Number(it.gst_percent || 0);
    const disc = Number(it.discount_percent || 0);
    const gstMult = 1 + gstRate / 100;

    let basePrice = Number(it.price);
    if (!Number.isFinite(basePrice) || basePrice <= 0) {
      const spGst = Number(it.price_gst || 0);
      basePrice = gstMult > 0 ? spGst / gstMult : spGst;
    }

    // Match print.html: discounted taxable value before GST
    let discountedBase = basePrice * (1 - disc / 100);
    // Guard against rows where price_gst was manually overridden without recalculating disc
    const expectedIncl = discountedBase * gstMult;
    const actualIncl = Number(it.price_gst || 0);
    if (actualIncl > 0 && Math.abs(expectedIncl - actualIncl) > 0.05) {
      discountedBase = gstMult > 0 ? actualIncl / gstMult : actualIncl;
    }

    const taxable = qty * discountedBase;
    const gstAmt = taxable * (gstRate / 100);

    totalTaxable += taxable;
    totalGst += gstAmt;

    const existing = map.get(gstRate) || { taxable: 0, gst: 0 };
    existing.taxable += taxable;
    existing.gst += gstAmt;
    map.set(gstRate, existing);
  }

  const slabs: GstSlabRow[] = Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rate, val]) => ({
      rate,
      taxable: val.taxable,
      cgst: isInterState ? 0 : val.gst / 2,
      sgst: isInterState ? 0 : val.gst / 2,
      igst: isInterState ? val.gst : 0,
      gstTotal: val.gst,
      grossTotal: val.taxable + val.gst,
    }));

  const calculatedGross = totalTaxable + totalGst;
  const roundOff =
    doc.roundOff !== undefined && Number.isFinite(doc.roundOff)
      ? doc.roundOff
      : Number((Number(doc.totalAmount || 0) - calculatedGross).toFixed(2));

  return { isInterState, slabs, totalTaxable, totalGst, calculatedGross, roundOff };
}

interface BillShareNativePlugin {
  openWhatsAppChat(options: {
    phone: string;
    text: string;
    base64?: string;
    filename?: string;
  }): Promise<{ opened: boolean; phone: string; imagePrepared?: boolean }>;
  shareBill(options: {
    base64: string;
    filename: string;
    text: string;
    phone?: string;
    preferWhatsApp?: boolean;
  }): Promise<{ shared: boolean }>;
}

const BillShareNative = registerPlugin<BillShareNativePlugin>('BillShare');

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function isSalesPackDocument(doc: PrintableDocument): boolean {
  return Boolean(doc.isSalesPack || /PACKING|ITEM DETAILS/i.test(doc.title || ''));
}

export function buildBillWhatsAppText(doc: PrintableDocument): string {
  const isInterlock = doc.items.some((it) => String(it.department || '').toUpperCase() === 'INTERLOCK');
  const companyName = isInterlock ? 'SN TRADERS' : 'VAJRA LIGHTS & ELECTRICALS';
  const isPackDoc = isSalesPackDocument(doc);
  const tax = computeBillTaxSummary(doc);
  const gstBreakupLines =
    !isPackDoc && tax.slabs.length > 0
      ? [
          `*GST Summary:*`,
          ...tax.slabs.map((s) =>
            tax.isInterState
              ? `• ${s.rate}%: Taxable ₹${s.taxable.toFixed(2)} | IGST ₹${s.igst.toFixed(2)}`
              : `• ${s.rate}%: Taxable ₹${s.taxable.toFixed(2)} | CGST ₹${s.cgst.toFixed(2)} + SGST ₹${s.sgst.toFixed(2)}`
          ),
        ]
      : [];

  const lines = [
    `🏬 *${companyName}*`,
    `📍 ${SHOP_INFO.address}`,
    `📞 ${SHOP_INFO.phones.replace('PH: ', '')}`,
    `🪪 ${SHOP_INFO.gstin}`,
    `━━━━━━━━━━━━━━━━━━`,
    ...(!isPackDoc ? [`🧾 *${doc.title}: ${doc.docNumber}*`] : []),
    `📅 Date: ${formatShortDate(doc.date)}`,
    `👤 Customer: ${doc.customerName || 'Walk-in'}`,
    ...(doc.customerAddress ? [`🏠 Place: ${doc.customerAddress}`] : []),
    ...(doc.customerGst ? [`🔖 Customer GSTIN: ${doc.customerGst}`] : []),
    `━━━━━━━━━━━━━━━━━━`,
    ...doc.items.map((it, idx) => {
      const unitRate = isPackDoc ? getPreGstUnitRate(it) : Number(it.price_gst || 0);
      const lineAmt = Number(it.quantity || 0) * unitRate;
      return `${idx + 1}. ${it.item_name}\n   ${it.quantity} × ₹${unitRate.toFixed(2)} = *₹${lineAmt.toFixed(2)}*`;
    }),
    `━━━━━━━━━━━━━━━━━━`,
    ...gstBreakupLines,
    ...(!isPackDoc && tax.totalGst > 0
      ? [`📊 Taxable: ${formatINR(tax.totalTaxable)} | Total GST: ${formatINR(tax.totalGst)}`]
      : []),
    `💰 *GRAND TOTAL: ${formatINR(doc.totalAmount)}*`,
    ...(doc.paymentType ? [`💳 Payment: ${doc.paymentType}`] : []),
    ...(doc.paidAmount !== undefined && doc.paymentType && doc.paymentType !== 'CASH'
      ? [`✅ Paid: ${formatINR(doc.paidAmount)}`]
      : []),
    ...(doc.balanceAmount && doc.balanceAmount > 0 ? [`⏳ Balance Due: ${formatINR(doc.balanceAmount)}`] : []),
    `━━━━━━━━━━━━━━━━━━`,
    `📲 UPI: ${SHOP_INFO.upiId}`,
    `🏦 A/C: ${SHOP_INFO.bankAc} | IFSC: ${SHOP_INFO.bankIfsc}`,
    '',
    'Thank you for shopping with VAJRA! 🙏',
  ];
  return lines.join('\n');
}

export interface GeneratedBillImage {
  blob: Blob;
  file: File;
  base64: string;
  filename: string;
}

/**
 * Renders a razor-sharp 1080px HD printable GST Invoice PNG on an offscreen Canvas,
 * complete with official VAJRA shop address, phone, email, GSTIN, item table,
 * GST tax breakup table (CGST/SGST or IGST), bank details, UPI QR, and terms.
 */
export async function generateBillImage(doc: PrintableDocument): Promise<GeneratedBillImage> {
  const W = 1080;
  const PAD = 44;
  const INNER = W - PAD * 2;
  const FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';

  const isInterlock = doc.items.some((it) => String(it.department || '').toUpperCase() === 'INTERLOCK');
  const companyName = isInterlock ? 'SN TRADERS' : 'VAJRA LIGHTS & ELECTRICALS';
  const isPackDoc = isSalesPackDocument(doc);
  const tax = computeBillTaxSummary(doc);
  const qrImg = await loadImage('./paymentQR.png');

  // Measure pass for dynamic canvas height
  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = W;
  measureCanvas.height = 100;
  const mctx = measureCanvas.getContext('2d')!;

  const colItemW = 440;
  mctx.font = `700 21px ${FONT}`;
  const measuredItems = doc.items.map((it) => {
    const nameLines = wrapText(mctx, it.item_name || it.item_code, colItemW);
    const subParts = [it.item_code];
    if (it.hsn_code) subParts.push(`HSN ${it.hsn_code}`);
    if (it.discount_percent && Number(it.discount_percent) > 0) subParts.push(`Disc ${it.discount_percent}%`);
    const subText = subParts.filter(Boolean).join(' • ');
    const rowH = Math.max(62, nameLines.length * 26 + 32);
    return { item: it, nameLines, subText, rowH };
  });

  const custAddressLines = doc.customerAddress ? wrapText(mctx, doc.customerAddress, 460).slice(0, 2) : [];
  const custLinesCount =
    2 +
    (doc.customerMobile ? 1 : 0) +
    (doc.customerGst ? 1 : 0) +
    custAddressLines.length;
  const metaRightCount = 3 + (doc.paymentType ? 1 : 0) + (doc.salesman ? 1 : 0);
  const metaBoxH = Math.max(custLinesCount, metaRightCount) * 28 + 38;

  const shopHeaderH = 192;
  const tableHeaderH = 48;
  const itemsTotalH = measuredItems.reduce((s, r) => s + r.rowH, 0);
  const gstTableH =
    tax.slabs.length > 0
      ? isPackDoc
        ? 26 + (tax.slabs.length + 1) * 22 + 12
        : 44 + (tax.slabs.length + 1) * 36 + 18
      : 0;
  const footerSummaryH = 260 + (doc.remark ? 28 : 0);
  const termsH = 92;

  const totalH =
    PAD +
    shopHeaderH +
    18 +
    metaBoxH +
    22 +
    tableHeaderH +
    itemsTotalH +
    24 +
    gstTableH +
    18 +
    footerSummaryH +
    termsH +
    PAD;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = Math.ceil(totalH);
  const ctx = canvas.getContext('2d')!;

  // Crisp White Paper Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Top Brand Accent Strip
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1d4ed8');
  grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 12);

  let y = PAD + 10;

  // Official Shop Header (Left: Name, Address, Phone, Email | Right: State, GSTIN)
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = `900 32px ${FONT}`;
  ctx.fillText(companyName, PAD, y + 30);

  ctx.fillStyle = '#334155';
  ctx.font = `700 17px ${FONT}`;
  ctx.fillText(SHOP_INFO.hoLine, PAD, y + 58);

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 18px ${FONT}`;
  ctx.fillText(SHOP_INFO.address, PAD, y + 84);

  ctx.fillStyle = '#1e293b';
  ctx.font = `800 18px ${FONT}`;
  ctx.fillText(SHOP_INFO.phones, PAD, y + 110);

  ctx.fillStyle = '#475569';
  ctx.font = `600 16px ${FONT}`;
  ctx.fillText(SHOP_INFO.email, PAD, y + 134);

  // Right Shop GSTIN & State
  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 18px ${FONT}`;
  ctx.fillText(SHOP_INFO.state, W - PAD, y + 34);
  ctx.fillStyle = '#1d4ed8';
  ctx.font = `900 18px ${FONT}`;
  ctx.fillText(SHOP_INFO.gstin, W - PAD, y + 62);

  // Document Title Banner Bar (subtle faint muted style for Sales+Packing PACKING BILL)
  drawRoundedRect(ctx, PAD, y + 148, INNER, 40, 10);
  if (isPackDoc) {
    ctx.fillStyle = '#f1f5f9';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 16px ${FONT}`;
    ctx.fillText('PACKING BILL', W / 2, y + 174);
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 20px ${FONT}`;
    ctx.fillText(doc.title.toUpperCase(), W / 2, y + 175);
  }

  y += shopHeaderH + 18;

  // Customer & Document Metadata Card
  drawRoundedRect(ctx, PAD, y, INNER, metaBoxH, 16);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  let ly = y + 30;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748b';
  ctx.font = `800 15px ${FONT}`;
  ctx.fillText('CONSIGNEE / CUSTOMER', PAD + 20, ly);
  ly += 28;
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 22px ${FONT}`;
  ctx.fillText((doc.customerName || 'WALK-IN CUSTOMER').slice(0, 34), PAD + 20, ly);
  ctx.fillStyle = '#334155';
  ctx.font = `600 18px ${FONT}`;
  for (const addrLine of custAddressLines) {
    ly += 26;
    ctx.fillText(addrLine, PAD + 20, ly);
  }
  if (doc.customerMobile) {
    ly += 26;
    ctx.fillText(`Mobile: ${doc.customerMobile}`, PAD + 20, ly);
  }
  if (doc.customerGst) {
    ly += 26;
    ctx.fillText(`GSTIN: ${doc.customerGst}`, PAD + 20, ly);
  }

  let ry = y + 30;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.font = `800 15px ${FONT}`;
  ctx.fillText(isPackDoc ? 'DETAILS' : 'BILL DETAILS', W - PAD - 20, ry);
  if (!isPackDoc) {
    ry += 28;
    ctx.fillStyle = '#0f172a';
    ctx.font = `900 22px ${FONT}`;
    ctx.fillText(`Bill No: ${doc.docNumber || 'AUTO'}`, W - PAD - 20, ry);
  }
  ctx.fillStyle = '#334155';
  ctx.font = `600 18px ${FONT}`;
  ry += 26;
  ctx.fillText(`Date: ${formatShortDate(doc.date)}`, W - PAD - 20, ry);
  if (doc.paymentType) {
    ry += 26;
    ctx.fillStyle = '#0f172a';
    ctx.font = `800 18px ${FONT}`;
    ctx.fillText(`Payment: ${doc.paymentType} BILL`, W - PAD - 20, ry);
  }
  if (doc.salesman) {
    ry += 26;
    ctx.fillStyle = '#475569';
    ctx.font = `600 18px ${FONT}`;
    ctx.fillText(`S.Man: ${doc.salesman}`, W - PAD - 20, ry);
  }

  y += metaBoxH + 22;

  // Items Table Header
  drawRoundedRect(ctx, PAD, y, INNER, tableHeaderH, 10);
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();

  const xHash = PAD + 14;
  const xItem = PAD + 52;
  const xQty = PAD + 605;
  const xRate = PAD + 735;
  const xGst = PAD + 828;
  const xTotal = W - PAD - 16;

  ctx.fillStyle = '#1e293b';
  ctx.font = `800 16px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('#', xHash, y + 30);
  ctx.fillText('ITEM DESCRIPTION', xItem, y + 30);
  ctx.textAlign = 'right';
  ctx.fillText('QTY', xQty, y + 30);
  ctx.fillText('RATE', xRate, y + 30);
  ctx.fillText(tax.isInterState ? 'IGST' : 'GST', xGst, y + 30);
  ctx.fillText('AMOUNT', xTotal, y + 30);

  y += tableHeaderH;

  // Items Rows
  measuredItems.forEach((row, idx) => {
    if (idx % 2 === 1) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(PAD, y, INNER, row.rowH);
    }

    const it = row.item;
    const unitRate = isPackDoc ? getPreGstUnitRate(it) : Number(it.price_gst || 0);
    const lineTotal = Number(it.quantity || 0) * unitRate;
    const firstLineY = y + 28;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748b';
    ctx.font = `700 19px ${FONT}`;
    ctx.fillText(String(idx + 1), xHash, firstLineY);

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 21px ${FONT}`;
    row.nameLines.forEach((line, li) => {
      ctx.fillText(line, xItem, firstLineY + li * 26);
    });

    ctx.fillStyle = '#64748b';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText(row.subText, xItem, firstLineY + row.nameLines.length * 26 - 2);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 20px ${FONT}`;
    ctx.fillText(String(it.quantity), xQty, firstLineY);

    ctx.font = `600 19px ${FONT}`;
    ctx.fillText(unitRate.toFixed(2), xRate, firstLineY);

    ctx.fillStyle = '#64748b';
    ctx.font = `600 17px ${FONT}`;
    ctx.fillText(`${Number(it.gst_percent || 0)}%`, xGst, firstLineY);

    ctx.fillStyle = '#0f172a';
    ctx.font = `800 21px ${FONT}`;
    ctx.fillText(lineTotal.toFixed(2), xTotal, firstLineY);

    y += row.rowH;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD, y);
    ctx.lineTo(W - PAD, y);
    ctx.stroke();
  });

  y += 24;

  // GST SUMMARY BREAKUP TABLE (compact, small & subtle on left side for Sales+Packing; full-width for regular invoices!)
  if (tax.slabs.length > 0) {
    if (isPackDoc) {
      const miniW = 430;
      const miniRowH = 22;
      const miniHeadH = 22;
      const gTableH = miniHeadH + (tax.slabs.length + 1) * miniRowH;

      ctx.textAlign = 'left';
      ctx.fillStyle = '#94a3b8';
      ctx.font = `600 11px ${FONT}`;
      ctx.fillText('GST Summary', PAD, y - 4);

      drawRoundedRect(ctx, PAD, y + 2, miniW, gTableH, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(PAD + 1, y + 3, miniW - 2, miniHeadH - 1);

      const gxRate = PAD + 10;
      const gxTaxable = PAD + 145;
      const gxCgst = PAD + 235;
      const gxSgst = PAD + 325;
      const gxTotal = PAD + miniW - 10;

      ctx.fillStyle = '#94a3b8';
      ctx.font = `600 10.5px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText('GST', gxRate, y + 17);
      ctx.textAlign = 'right';
      ctx.fillText('Taxable', gxTaxable, y + 17);
      if (tax.isInterState) {
        ctx.fillText('IGST', gxSgst, y + 17);
      } else {
        ctx.fillText('CGST', gxCgst, y + 17);
        ctx.fillText('SGST', gxSgst, y + 17);
      }
      ctx.fillText('Total', gxTotal, y + 17);

      let gy = y + 2 + miniHeadH;
      tax.slabs.forEach((s) => {
        ctx.strokeStyle = '#f1f5f9';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(PAD, gy);
        ctx.lineTo(PAD + miniW, gy);
        ctx.stroke();

        ctx.fillStyle = '#64748b';
        ctx.font = `500 11px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(`${s.rate}%`, gxRate, gy + 15);
        ctx.textAlign = 'right';
        ctx.fillText(s.taxable.toFixed(2), gxTaxable, gy + 15);
        if (tax.isInterState) {
          ctx.fillText(s.igst.toFixed(2), gxSgst, gy + 15);
        } else {
          ctx.fillText(s.cgst.toFixed(2), gxCgst, gy + 15);
          ctx.fillText(s.sgst.toFixed(2), gxSgst, gy + 15);
        }
        ctx.fillText(s.grossTotal.toFixed(2), gxTotal, gy + 15);
        gy += miniRowH;
      });

      // Mini Totals Row
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(PAD + 1, gy, miniW - 2, miniRowH - 1);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(PAD, gy);
      ctx.lineTo(PAD + miniW, gy);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = `700 11px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText('Total', gxRate, gy + 15);
      ctx.textAlign = 'right';
      ctx.fillText(tax.totalTaxable.toFixed(2), gxTaxable, gy + 15);
      if (tax.isInterState) {
        ctx.fillText(tax.totalGst.toFixed(2), gxSgst, gy + 15);
      } else {
        ctx.fillText((tax.totalGst / 2).toFixed(2), gxCgst, gy + 15);
        ctx.fillText((tax.totalGst / 2).toFixed(2), gxSgst, gy + 15);
      }
      ctx.fillText(tax.calculatedGross.toFixed(2), gxTotal, gy + 15);

      y += gTableH + 14;
    } else {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#0f172a';
      ctx.font = `800 16px ${FONT}`;
      ctx.fillText('GST TAX SUMMARY', PAD, y - 6);

      const gTableH = 38 + (tax.slabs.length + 1) * 36;
      drawRoundedRect(ctx, PAD, y + 4, INNER, gTableH, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // GST Header bar
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(PAD + 1, y + 5, INNER - 2, 36);

      const gxRate = PAD + 22;
      const gxTaxable = PAD + 280;
      const gxCgst = PAD + 500;
      const gxSgst = PAD + 720;
      const gxTotal = W - PAD - 22;

      ctx.fillStyle = '#334155';
      ctx.font = `800 16px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText('GST %', gxRate, y + 29);
      ctx.textAlign = 'right';
      ctx.fillText('TAXABLE AMT', gxTaxable, y + 29);
      if (tax.isInterState) {
        ctx.fillText('IGST', gxSgst, y + 29);
      } else {
        ctx.fillText('CGST', gxCgst, y + 29);
        ctx.fillText('SGST', gxSgst, y + 29);
      }
      ctx.fillText('TOTAL', gxTotal, y + 29);

      let gy = y + 41;
      tax.slabs.forEach((s) => {
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(PAD, gy);
        ctx.lineTo(W - PAD, gy);
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.font = `700 17px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(`${s.rate}%`, gxRate, gy + 24);
        ctx.textAlign = 'right';
        ctx.fillText(s.taxable.toFixed(2), gxTaxable, gy + 24);
        if (tax.isInterState) {
          ctx.fillText(s.igst.toFixed(2), gxSgst, gy + 24);
        } else {
          ctx.fillText(s.cgst.toFixed(2), gxCgst, gy + 24);
          ctx.fillText(s.sgst.toFixed(2), gxSgst, gy + 24);
        }
        ctx.font = `800 17px ${FONT}`;
        ctx.fillText(s.grossTotal.toFixed(2), gxTotal, gy + 24);
        gy += 36;
      });

      // GST Totals Row
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(PAD + 1, gy, INNER - 2, 35);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(PAD, gy);
      ctx.lineTo(W - PAD, gy);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.font = `900 17px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText('TOTAL', gxRate, gy + 24);
      ctx.textAlign = 'right';
      ctx.fillText(tax.totalTaxable.toFixed(2), gxTaxable, gy + 24);
      if (tax.isInterState) {
        ctx.fillText(tax.totalGst.toFixed(2), gxSgst, gy + 24);
      } else {
        ctx.fillText((tax.totalGst / 2).toFixed(2), gxCgst, gy + 24);
        ctx.fillText((tax.totalGst / 2).toFixed(2), gxSgst, gy + 24);
      }
      ctx.fillText(tax.calculatedGross.toFixed(2), gxTotal, gy + 24);

      y += gTableH + 24;
    }
  }

  // Bold Divider before Bottom Summary
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();

  y += 22;

  // Footer Left: Payment QR + Bank Details + Item Qty Count
  if (qrImg) {
    drawRoundedRect(ctx, PAD, y, 136, 136, 14);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.drawImage(qrImg, PAD + 6, y + 6, 124, 124);
  }

  const infoX = qrImg ? PAD + 156 : PAD;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 19px ${FONT}`;
  ctx.fillText('Scan to Pay (UPI)', infoX, y + 26);
  ctx.fillStyle = '#334155';
  ctx.font = `700 17px ${FONT}`;
  ctx.fillText(`UPI: ${SHOP_INFO.upiId}`, infoX, y + 52);
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 17px ${FONT}`;
  ctx.fillText(`A/C No: ${SHOP_INFO.bankAc}`, infoX, y + 82);
  ctx.fillText(`IFSC: ${SHOP_INFO.bankIfsc}`, infoX, y + 106);

  const totalQty = doc.items.reduce((s, r) => s + Number(r.quantity || 0), 0);
  ctx.fillStyle = '#64748b';
  ctx.font = `700 16px ${FONT}`;
  ctx.fillText(`Items: ${doc.items.length}  •  Total Qty: ${totalQty}`, infoX, y + 134);
  if (doc.remark) {
    ctx.fillStyle = '#475569';
    ctx.font = `italic 600 16px ${FONT}`;
    ctx.fillText(`Note: ${doc.remark.slice(0, 44)}`, infoX, y + 162);
  }

  // Footer Right: Taxable, GST, Round Off, GRAND TOTAL, Paid, Balance
  let ty = y + 22;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#475569';
  ctx.font = `700 18px ${FONT}`;
  ctx.fillText(`Taxable Amount:  ${formatINR(tax.totalTaxable)}`, W - PAD, ty);
  ty += 28;
  ctx.fillText(`Total GST:  ${formatINR(tax.totalGst)}`, W - PAD, ty);
  ty += 28;
  if (Math.abs(tax.roundOff) > 0.001) {
    ctx.fillText(`Round Off:  ${tax.roundOff > 0 ? '+' : ''}${tax.roundOff.toFixed(2)}`, W - PAD, ty);
    ty += 28;
  }

  ty += 16;
  const totalPillW = 370;
  drawRoundedRect(ctx, W - PAD - totalPillW, ty - 28, totalPillW, 56, 14);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.font = `800 16px ${FONT}`;
  ctx.fillText('GRAND TOTAL', W - PAD - totalPillW + 18, ty + 7);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'right';
  ctx.font = `900 27px ${FONT}`;
  ctx.fillText(formatINR(doc.totalAmount), W - PAD - 18, ty + 10);
  ty += 52;

  if (doc.paidAmount !== undefined) {
    ctx.fillStyle = '#047857';
    ctx.font = `800 19px ${FONT}`;
    ctx.fillText(`Paid: ${formatINR(doc.paidAmount)}`, W - PAD, ty);
    ty += 28;
  }
  if (doc.balanceAmount !== undefined && doc.balanceAmount > 0) {
    ctx.fillStyle = '#e11d48';
    ctx.font = `800 20px ${FONT}`;
    ctx.fillText(`Balance Due: ${formatINR(doc.balanceAmount)}`, W - PAD, ty);
  }

  // Bottom Terms & Thank You Strip
  const termsStartY = canvas.height - PAD - termsH + 22;
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD, termsStartY - 14);
  ctx.lineTo(W - PAD, termsStartY - 14);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748b';
  ctx.font = `600 14px ${FONT}`;
  SHOP_INFO.terms.forEach((line, idx) => {
    ctx.fillText(line, W / 2, termsStartY + idx * 20);
  });
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 16px ${FONT}`;
  ctx.fillText(`Thank you for your valuable patronage! Visit Again — ${companyName}`, W / 2, termsStartY + 66);

  const safeDocNo = (doc.docNumber || 'BILL').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeDate = (doc.date || 'TODAY').replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = isPackDoc ? `VAJRA_PACKING_BILL_${safeDate}.png` : `VAJRA_${safeDocNo}.png`;

  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] || '';
  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to generate bill image'))), 'image/png');
  });
  const file = new File([blob], filename, { type: 'image/png' });

  return { blob, file, base64, filename };
}

export async function downloadBillImageFile(img: GeneratedBillImage) {
  if (Capacitor.isNativePlatform()) {
    await BillShareNative.shareBill({
      base64: img.base64,
      filename: img.filename,
      text: '',
      preferWhatsApp: false,
    });
    return;
  }
  const url = URL.createObjectURL(img.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = img.filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function openDirectWhatsAppUrl(phone: string, message: string): void {
  const cleaned = formatWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message);
  const url = cleaned ? `https://wa.me/${cleaned}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isMobile) {
    window.location.href = url;
  } else {
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) window.location.href = url;
  }
}

export async function shareBillImageViaSheet(
  doc: PrintableDocument
): Promise<{ method: 'native' | 'webshare' | 'download_fallback' | 'cancelled' }> {
  const text = buildBillWhatsAppText(doc);
  const img = await generateBillImage(doc);
  const phone = normalizeMobile10(doc.customerMobile);

  if (Capacitor.isNativePlatform()) {
    await BillShareNative.shareBill({
      base64: img.base64,
      filename: img.filename,
      text,
      phone,
      preferWhatsApp: true,
    });
    return { method: 'native' };
  }

  const nav = navigator as Navigator & {
    canShare?: (data?: ShareData) => boolean;
  };
  if (typeof nav.share === 'function') {
    const shareData: ShareData = {
      files: [img.file],
      title: `${doc.title} ${doc.docNumber}`,
      text,
    };
    const canShareFiles = typeof nav.canShare === 'function' ? nav.canShare(shareData) : true;
    if (canShareFiles) {
      try {
        await nav.share(shareData);
        return { method: 'webshare' };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { method: 'cancelled' };
        }
      }
    }
  }

  await downloadBillImageFile(img);
  openWhatsApp(doc.customerMobile, text);
  return { method: 'download_fallback' };
}

/**
 * Primary WhatsApp Bill share — matches newsoq.html + enhanced for Android/iOS (0 KB Cloudinary!):
 * - When customer mobile number is entered:
 *   1. Generates the local HD GST Bill PNG right on the device.
 *   2. Android APK: saves it into Gallery (Pictures/VAJRA Bills, #1 recent photo) AND copies it to
 *      Android Clipboard (1-tap Paste on keyboard), then IMMEDIATELY opens WhatsApp directly into
 *      that exact customer's chat (+91 XXXXXXXXXX — works for BOTH saved & unsaved numbers!) with
 *      the full formatted GST Text Bill already typed in!
 *   3. Web App / PC / iPhone: copies the PNG image to Clipboard (or downloads it locally just like
 *      newsoq.html), then IMMEDIATELY opens https://wa.me/91XXXXXXXXXX?text=... directly into that
 *      exact customer's chat with the full formatted GST Text Bill!
 * - When no customer mobile is entered: shares the local Bill PNG + text via Share Sheet.
 */
export async function shareBillToWhatsApp(
  doc: PrintableDocument
): Promise<{ method: 'direct_with_local_image' | 'native' | 'webshare' | 'download_fallback' | 'cancelled'; imageCopied?: boolean }> {
  const phone10 = normalizeMobile10(doc.customerMobile);

  if (phone10.length >= 10) {
    const text = buildBillWhatsAppText(doc);
    const img = await generateBillImage(doc);

    if (Capacitor.isNativePlatform()) {
      await BillShareNative.openWhatsAppChat({
        phone: phone10,
        text,
        base64: img.base64,
        filename: img.filename,
      });
      return { method: 'direct_with_local_image', imageCopied: true };
    }

    // Web App / iPhone / Desktop: copy PNG image to clipboard (or save locally) + open customer's exact WhatsApp chat!
    let copied = false;
    try {
      const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (navigator.clipboard?.write && ClipboardItemCtor) {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': img.blob })]);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      await downloadBillImageFile(img);
    }

    openDirectWhatsAppUrl(phone10, text);
    return { method: 'direct_with_local_image', imageCopied: copied };
  }

  return shareBillImageViaSheet(doc);
}
