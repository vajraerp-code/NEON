import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, Share2, Download, Loader2, Image as ImageIcon } from 'lucide-react';
import { formatINR, formatShortDate, normalizeMobile10 } from '../lib/format';
import {
  SHOP_INFO,
  computeBillTaxSummary,
  downloadBillImageFile,
  generateBillImage,
  getPreGstUnitRate,
  shareBillImageViaSheet,
  shareBillToWhatsApp,
} from '../lib/billImage';
import { useToast } from './Toast';

export interface PrintableDocItem {
  item_code: string;
  item_name: string;
  hsn_code?: string;
  quantity: number;
  price: number;
  discount_percent?: number;
  gst_percent?: number;
  price_gst: number;
  department?: string;
}

export interface PrintableDocument {
  title: string;
  docNumber: string;
  date: string;
  customerName: string;
  customerMobile?: string;
  customerGst?: string;
  customerAddress?: string;
  paymentType?: string;
  paidAmount?: number;
  balanceAmount?: number;
  salesman?: string;
  remark?: string;
  totalAmount: number;
  roundOff?: number;
  isSalesPack?: boolean;
  items: PrintableDocItem[];
}

interface Props {
  doc: PrintableDocument | null;
  onClose: () => void;
}

export const BillPrintModal: React.FC<Props> = ({ doc, onClose }) => {
  const { toast } = useToast();
  const [sharing, setSharing] = useState(false);
  const [sharingImg, setSharingImg] = useState(false);
  const [downloading, setDownloading] = useState(false);

  if (!doc) return null;

  const isInterlock = doc.items.some((it) => String(it.department || '').toUpperCase() === 'INTERLOCK');
  const companyName = isInterlock ? 'SN TRADERS' : 'VAJRA LIGHTS & ELECTRICALS';
  const isPackDoc = Boolean(doc.isSalesPack || /PACKING|ITEM DETAILS/i.test(doc.title || ''));
  const displayTitle = isPackDoc ? 'PACKING BILL' : doc.title;
  const tax = computeBillTaxSummary(doc);
  const custPhone10 = normalizeMobile10(doc.customerMobile);

  const handleWhatsAppShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const res = await shareBillToWhatsApp(doc);
      if (res.method === 'direct_with_local_image') {
        toast(
          res.imageCopied
            ? `WhatsApp opened for ${custPhone10} — Bill Image copied & saved to Gallery!`
            : `WhatsApp opened for ${custPhone10} — Bill Image downloaded!`,
          'success'
        );
      } else if (res.method === 'download_fallback') {
        toast('Bill image downloaded — attach it in WhatsApp!', 'info');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to share bill', 'error');
    } finally {
      setSharing(false);
    }
  };

  const handleShareRawImage = async () => {
    if (sharingImg) return;
    setSharingImg(true);
    try {
      const res = await shareBillImageViaSheet(doc);
      if (res.method === 'download_fallback') {
        toast('Bill image downloaded — attach it in WhatsApp!', 'info');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to share bill image', 'error');
    } finally {
      setSharingImg(false);
    }
  };

  const handleDownloadBillImage = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const img = await generateBillImage(doc);
      await downloadBillImageFile(img);
      toast(`Bill image ready: ${img.filename}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save bill image', 'error');
    } finally {
      setDownloading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl max-h-[94vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50 no-print gap-2">
          <div className="min-w-0">
            <h3 className="font-bold text-slate-900 text-sm truncate">{displayTitle}</h3>
            {!isPackDoc && <p className="text-xs text-slate-500">{doc.docNumber}</p>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={sharing}
              onClick={handleWhatsAppShare}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60 transition"
              title={
                custPhone10
                  ? `Open WhatsApp directly for +91 ${custPhone10} + Copy/Save HD Bill Image`
                  : 'Share Local HD Bill Image + Text on WhatsApp'
              }
            >
              {sharing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
              WhatsApp Bill
            </button>
            <button
              type="button"
              disabled={sharingImg}
              onClick={handleShareRawImage}
              className="p-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold flex items-center gap-1 disabled:opacity-60"
              title="Attach Raw Bill Image via Share Sheet"
              aria-label="Attach Raw Bill Image"
            >
              {sharingImg ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={handleDownloadBillImage}
              className="p-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 disabled:opacity-60"
              title="Download Bill Image (PNG)"
              aria-label="Download Bill Image"
            >
              {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
            <button type="button" onClick={onClose} className="p-2 rounded-xl hover:bg-slate-200 text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Invoice Surface (100% crisp white paper matching HD PNG in both Day & Dark mode) */}
        <div id="vajra-print-area" className="bg-white overflow-y-auto text-slate-900 text-xs">
          {/* Matching Brand Top Accent Bar */}
          <div
            className="h-2 w-full"
            style={{ background: 'linear-gradient(90deg, #0f172a 0%, #1d4ed8 50%, #0f172a 100%)' }}
          />
          <div className="p-4 sm:p-6">
          {/* Official Shop Header */}
          <div className="border-b-2 border-slate-900 pb-3 mb-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <div className="text-base sm:text-lg font-black tracking-wide text-slate-950">{companyName}</div>
                <div className="text-[10px] font-semibold text-slate-600">{SHOP_INFO.hoLine}</div>
                <div className="text-[11px] font-bold text-slate-800">{SHOP_INFO.address}</div>
                <div className="text-[11px] font-extrabold text-slate-900">{SHOP_INFO.phones}</div>
                <div className="text-[10px] text-slate-600">{SHOP_INFO.email}</div>
              </div>
              <div className="text-left sm:text-right text-[11px]">
                <div className="font-extrabold text-slate-900">{SHOP_INFO.state}</div>
                <div className="font-black text-blue-700">{SHOP_INFO.gstin}</div>
              </div>
            </div>
            {isPackDoc ? (
              <div className="mt-2.5 py-1 rounded-lg bg-slate-100/80 text-slate-400 text-center text-[10px] font-semibold tracking-widest uppercase">
                PACKING BILL
              </div>
            ) : (
              <div className="mt-2.5 py-1 rounded-lg bg-slate-900 text-white text-center text-[11px] font-extrabold tracking-widest uppercase">
                {doc.title}
              </div>
            )}
          </div>

          {/* Customer & Bill Info */}
          <div className="grid grid-cols-2 gap-3 mb-4 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <div>
              <div className="text-[10px] uppercase font-bold text-slate-500">Consignee / Customer</div>
              <div className="font-bold text-sm text-slate-900">{doc.customerName || 'WALK-IN CUSTOMER'}</div>
              {doc.customerAddress && <div className="text-slate-700 whitespace-pre-line">{doc.customerAddress}</div>}
              {doc.customerMobile && <div className="text-slate-700">Mob: {doc.customerMobile}</div>}
              {doc.customerGst && <div className="text-slate-700">GSTIN: {doc.customerGst}</div>}
            </div>
            <div className="text-right">
              <div className="text-[10px] uppercase font-bold text-slate-500">{isPackDoc ? 'Details' : 'Bill Details'}</div>
              {!isPackDoc && <div className="font-bold text-sm">{doc.docNumber}</div>}
              <div className="text-slate-600">Date: {formatShortDate(doc.date)}</div>
              {doc.paymentType && <div className="font-bold text-slate-800">Payment: {doc.paymentType} BILL</div>}
              {doc.salesman && <div className="text-slate-600">S.Man: {doc.salesman}</div>}
            </div>
          </div>

          {/* Items Table */}
          <table className="w-full border-collapse mb-4">
            <thead>
              <tr className="border-y border-slate-300 bg-slate-100 text-[10px] uppercase text-slate-700">
                <th className="py-2 px-1.5 text-left">#</th>
                <th className="py-2 px-1.5 text-left">Item</th>
                <th className="py-2 px-1.5 text-right">Qty</th>
                <th className="py-2 px-1.5 text-right">Rate</th>
                <th className="py-2 px-1.5 text-right">{tax.isInterState ? 'IGST' : 'GST'}</th>
                <th className="py-2 px-1.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {doc.items.map((it, i) => {
                const unitRate = isPackDoc ? getPreGstUnitRate(it) : Number(it.price_gst || 0);
                const lineTotal = Number(it.quantity || 0) * unitRate;
                return (
                  <tr key={`${it.item_code}-${i}`} className="border-b border-slate-100">
                    <td className="py-1.5 px-1.5 text-slate-500">{i + 1}</td>
                    <td className="py-1.5 px-1.5">
                      <div className="font-semibold text-slate-900">{it.item_name}</div>
                      <div className="text-[10px] text-slate-500">
                        {it.item_code}
                        {it.hsn_code ? ` • HSN ${it.hsn_code}` : ''}
                        {it.discount_percent && Number(it.discount_percent) > 0 ? ` • -${it.discount_percent}%` : ''}
                      </div>
                    </td>
                    <td className="py-1.5 px-1.5 text-right font-semibold">{it.quantity}</td>
                    <td className="py-1.5 px-1.5 text-right">{unitRate.toFixed(2)}</td>
                    <td className="py-1.5 px-1.5 text-right text-slate-500">{Number(it.gst_percent || 0)}%</td>
                    <td className="py-1.5 px-1.5 text-right font-bold">{lineTotal.toFixed(2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* GST Summary Breakup Table (compact, small & subtle on left side for Sales+Packing) */}
          {tax.slabs.length > 0 && (
            <div className={isPackDoc ? 'mb-3 max-w-[260px]' : 'mb-4'}>
              <div
                className={
                  isPackDoc
                    ? 'text-[8.5px] font-semibold text-slate-400 mb-0.5'
                    : 'text-[10px] font-extrabold uppercase tracking-wider text-slate-600 mb-1'
                }
              >
                {isPackDoc ? 'GST Summary' : 'GST Tax Summary'}
              </div>
              <table
                className={
                  isPackDoc
                    ? 'w-full border-collapse border border-slate-200 text-[8.5px] text-slate-400'
                    : 'w-full border-collapse border border-slate-300 text-[11px]'
                }
              >
                <thead>
                  <tr className={isPackDoc ? 'bg-slate-50 text-slate-400 font-semibold' : 'bg-slate-100 text-slate-700 font-bold'}>
                    <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-left' : 'border border-slate-300 py-1 px-2 text-left'}>
                      {isPackDoc ? 'GST' : 'GST %'}
                    </th>
                    <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                      Taxable
                    </th>
                    {tax.isInterState ? (
                      <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                        IGST
                      </th>
                    ) : (
                      <>
                        <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                          CGST
                        </th>
                        <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                          SGST
                        </th>
                      </>
                    )}
                    <th className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tax.slabs.map((s) => (
                    <tr key={s.rate}>
                      <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1' : 'border border-slate-300 py-1 px-2 font-bold'}>
                        {s.rate}%
                      </td>
                      <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                        {s.taxable.toFixed(2)}
                      </td>
                      {tax.isInterState ? (
                        <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                          {s.igst.toFixed(2)}
                        </td>
                      ) : (
                        <>
                          <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                            {s.cgst.toFixed(2)}
                          </td>
                          <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                            {s.sgst.toFixed(2)}
                          </td>
                        </>
                      )}
                      <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right font-bold'}>
                        {s.grossTotal.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                  <tr className={isPackDoc ? 'bg-slate-50/70 font-semibold' : 'bg-slate-50 font-extrabold'}>
                    <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1' : 'border border-slate-300 py-1 px-2'}>Total</td>
                    <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                      {tax.totalTaxable.toFixed(2)}
                    </td>
                    {tax.isInterState ? (
                      <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                        {tax.totalGst.toFixed(2)}
                      </td>
                    ) : (
                      <>
                        <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                          {(tax.totalGst / 2).toFixed(2)}
                        </td>
                        <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                          {(tax.totalGst / 2).toFixed(2)}
                        </td>
                      </>
                    )}
                    <td className={isPackDoc ? 'border border-slate-200 py-0.5 px-1 text-right' : 'border border-slate-300 py-1 px-2 text-right'}>
                      {tax.calculatedGross.toFixed(2)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {/* QR + Bank + Totals */}
          <div className="flex items-start justify-between gap-4 border-t-2 border-slate-900 pt-3 flex-wrap break-inside-avoid">
            <div className="flex items-center gap-3">
              <img src="./paymentQR.png" alt="UPI QR" className="w-16 h-16 rounded-lg border border-slate-200 object-contain" />
              <div className="text-[10px] text-slate-700 max-w-[190px] space-y-0.5">
                <div className="font-bold text-slate-900">Scan to Pay (UPI)</div>
                <div>{SHOP_INFO.upiId}</div>
                <div className="font-semibold">A/C: {SHOP_INFO.bankAc}</div>
                <div className="font-semibold">IFSC: {SHOP_INFO.bankIfsc}</div>
                {doc.remark && <div className="mt-1 italic text-slate-500">Note: {doc.remark}</div>}
              </div>
            </div>
            <div className="text-right space-y-1 min-w-[165px] ml-auto">
              <div className="text-slate-600">Taxable: {formatINR(tax.totalTaxable)}</div>
              <div className="text-slate-600">GST: {formatINR(tax.totalGst)}</div>
              {Math.abs(tax.roundOff) > 0.001 && (
                <div className="text-slate-500">
                  Round Off: {tax.roundOff > 0 ? '+' : ''}
                  {tax.roundOff.toFixed(2)}
                </div>
              )}
              <div className="text-base font-black text-slate-950 border-t border-slate-300 pt-1">
                Total: {formatINR(doc.totalAmount)}
              </div>
              {doc.paidAmount !== undefined && (
                <div className="text-emerald-700 font-semibold">Paid: {formatINR(doc.paidAmount)}</div>
              )}
              {doc.balanceAmount !== undefined && doc.balanceAmount > 0 && (
                <div className="text-rose-600 font-bold">Balance: {formatINR(doc.balanceAmount)}</div>
              )}
            </div>
          </div>

          {/* Terms Footer */}
          <div className="mt-4 pt-2 border-t border-slate-200 text-center text-[9px] text-slate-500 space-y-0.5">
            {SHOP_INFO.terms.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
            <div className="font-bold text-slate-700 pt-0.5">
              Thank you for your valuable patronage. Visit Again!
            </div>
          </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
