import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  User,
  Unlock,
  Loader2,
  X,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Check,
  Keyboard,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import {
  BillCartItem,
  BillingConversionIntent,
  BillingEditIntent,
  CustomerRow,
  DocMode,
  StockBalanceRow,
} from '../lib/types';
import { formatINR, LoadProgress, normalizeMobile10, todayISO } from '../lib/format';
import { getSingleCustomerBalance } from '../lib/creditEngine';
import {
  loadCustomersCached,
  loadSeriesCached,
  loadStockBalanceWithProgress,
} from '../lib/catalogCache';
import { BillPrintModal, PrintableDocument } from '../components/BillPrintModal';
import { LoadingProgressBar } from '../components/LoadingProgressBar';
import { POSKeyboardActions, POSKeyboardDock } from '../components/POSKeyboardDock';
import {
  getKeySoundTheme,
  getKeySoundVolume,
  KeySoundTheme,
  playKeySound,
  setKeySoundTheme,
  setKeySoundVolume,
} from '../lib/keySound';

interface Props {
  conversionIntent?: BillingConversionIntent | null;
  onClearConversion?: () => void;
  editIntent?: BillingEditIntent | null;
  onClearEdit?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export const BillingPage: React.FC<Props> = ({
  conversionIntent,
  onClearConversion,
  editIntent,
  onClearEdit,
  onDirtyChange,
}) => {
  const { profile, isAdminOrOwner } = useAuth();
  const { toast } = useToast();

  const isVajraRestricted = (profile?.full_name || '').trim().toUpperCase() === 'VAJRA';

  const [docMode, setDocMode] = useState<DocMode>('sales');
  const [seriesList, setSeriesList] = useState<string[]>(['W']);
  const [seriesCode, setSeriesCode] = useState('W');
  const [nextPreviewNo, setNextPreviewNo] = useState<string>('Auto');
  const [billDate, setBillDate] = useState(todayISO());
  const [salesman, setSalesman] = useState(profile?.full_name || '');

  // Collapsible Customer & Header section (hidden while typing items!)
  const [showHeaderPanel, setShowHeaderPanel] = useState(false);

  // Customer fields
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [agentMobile, setAgentMobile] = useState('');
  const [customerGst, setCustomerGst] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [remark, setRemark] = useState('');
  const [customerBalance, setCustomerBalance] = useState<number | null>(null);

  // Payment
  const [paymentType, setPaymentType] = useState<'CASH' | 'CREDIT' | 'ADVANCE CREDIT'>('CASH');
  const [paidAmountInput, setPaidAmountInput] = useState('');
  const [salesOrderAdvance, setSalesOrderAdvance] = useState(0);
  const [convertingQuotationId, setConvertingQuotationId] = useState<number | null>(null);
  const [convertingOrderId, setConvertingOrderId] = useState<number | null>(null);
  const [convertingWebsiteEnquiryId, setConvertingWebsiteEnquiryId] = useState<number | null>(null);
  const [convertingOrderItems, setConvertingOrderItems] = useState<
    { id: number; item_code: string; quantity: number; sales_price_gst: number }[]
  >([]);
  const [quickPoTarget, setQuickPoTarget] = useState<{
    item_code: string;
    item_name: string;
    available: number;
    landing: number;
    minimum_qty: number;
    maximum_qty: number;
    billQty: number;
  } | null>(null);
  const [quickPoQty, setQuickPoQty] = useState('');
  const [quickPoRemark, setQuickPoRemark] = useState('');
  const [savingQuickPo, setSavingQuickPo] = useState(false);
  const [editingDoc, setEditingDoc] = useState<{
    mode: DocMode;
    id: number;
    linkedSalesId?: number;
    docNumber: string;
  } | null>(null);

  // Master data + live progress
  const [stockItems, setStockItems] = useState<StockBalanceRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [stockProgress, setStockProgress] = useState<LoadProgress>({
    label: 'Loading Stock...',
    loaded: 0,
    total: null,
    remaining: null,
    percent: 5,
  });

  // Search & Rapid Entry state
  const [showCustDrop, setShowCustDrop] = useState(false);
  const [activeCustomerField, setActiveCustomerField] = useState<
    'mobile' | 'name' | 'place' | 'gst' | 'salesman' | 'remark' | null
  >(null);
  const [itemQuery, setItemQuery] = useState('');
  const [draftItem, setDraftItem] = useState<StockBalanceRow | null>(null);
  const [draftQty, setDraftQty] = useState(''); // ALWAYS BLANK when selecting an item!
  const [draftPriceType, setDraftPriceType] = useState<'1' | '2' | '3' | 'L'>('1');
  const [draftPrice, setDraftPrice] = useState('');
  const [draftDisc, setDraftDisc] = useState('');
  const [stopAtDiscount, setStopAtDiscount] = useState(true);
  const [useBuiltInSearchKb, setUseBuiltInSearchKb] = useState(true);
  const [searchKbOpen, setSearchKbOpen] = useState(false);
  const [nativeInputFocused, setNativeInputFocused] = useState(false);
  const [bottomNavHeight, setBottomNavHeight] = useState(0);
  const [kbVolume, setKbVolume] = useState<number>(() => getKeySoundVolume());
  const [kbSoundTheme, setKbSoundTheme] = useState<KeySoundTheme>(() => getKeySoundTheme());
  const [showSoundPanel, setShowSoundPanel] = useState(false);
  const [priceInputMode, setPriceInputMode] = useState<'incl' | 'excl'>('incl'); // Default: Price+GST
  const [editingCell, setEditingCell] = useState<{ uid: string; field: 'qty' | 'price' | 'disc'; raw: string } | null>(null);
  const [activeField, setActiveField] = useState<'qty' | 'price' | 'disc'>('qty');
  const [replaceOnNextKey, setReplaceOnNextKey] = useState(false);
  const replaceOnNextKeyRef = useRef(false);
  const setReplaceNext = useCallback((v: boolean) => {
    replaceOnNextKeyRef.current = v;
    setReplaceOnNextKey(v);
  }, []);
  const customerMobileRef = useRef(customerMobile);
  customerMobileRef.current = customerMobile;

  // Refs for keyboard focus jumping & smooth scroll
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchCardRef = useRef<HTMLDivElement>(null);
  const draftPanelRef = useRef<HTMLDivElement>(null);

  const [cart, setCart] = useState<BillCartItem[]>([]);
  const [overStockUnlocked, setOverStockUnlocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [printDoc, setPrintDoc] = useState<PrintableDocument | null>(null);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      setLoadingCatalog(true);
      setStockProgress({ label: 'Loading Stock...', loaded: 0, total: null, remaining: null, percent: 5 });
      try {
        const [codes, stockData, custData] = await Promise.all([
          loadSeriesCached(),
          loadStockBalanceWithProgress(forceRefresh, (p) => setStockProgress(p)),
          loadCustomersCached(forceRefresh),
        ]);
        if (codes.length) {
          setSeriesList(codes);
          setSeriesCode((prev) => (codes.includes(prev) ? prev : codes[0]));
        }
        setStockItems(stockData);
        setCustomers(custData);
      } catch (err) {
        toast(`Failed to load stock: ${err instanceof Error ? err.message : 'Error'}`, 'error');
      } finally {
        setLoadingCatalog(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    loadCatalog(false);
  }, [loadCatalog]);

  // Peek next sales number whenever series changes
  useEffect(() => {
    if (!seriesCode || (docMode !== 'sales' && docMode !== 'sales_pack')) {
      setNextPreviewNo('Auto');
      return;
    }
    sb.rpc('peek_next_sales_number', { p_series: seriesCode }).then(({ data }) => {
      if (data) setNextPreviewNo(`${seriesCode}-${data}`);
    });
  }, [seriesCode, docMode]);

  // Mode side-effects
  useEffect(() => {
    if (docMode === 'sales_pack') {
      setSalesman('VAJRA');
    } else if (salesman === 'VAJRA' && profile?.full_name && profile.full_name.toUpperCase() !== 'VAJRA') {
      setSalesman(profile.full_name);
    }
    if (docMode === 'sales_order') {
      setPaymentType('CREDIT');
    }
  }, [docMode, profile?.full_name, salesman]);

  // Check customer credit balance when mobile changes
  useEffect(() => {
    const m = normalizeMobile10(customerMobile);
    if (m.length !== 10) {
      setCustomerBalance(null);
      return;
    }
    let alive = true;
    getSingleCustomerBalance(m, customerName)
      .then((bal) => {
        if (alive) setCustomerBalance(bal);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [customerMobile, customerName]);

  // Handle Quotation or Sales Order Conversion Intent
  useEffect(() => {
    if (!conversionIntent || !stockItems.length) return;
    (async () => {
      try {
        const stockMap = new Map(stockItems.map((s) => [s.item_code, s]));
        if (conversionIntent.kind === 'quotation') {
          const [{ data: head }, { data: items }] = await Promise.all([
            sb.from('quotation_details').select('*').eq('id', conversionIntent.id).single(),
            sb.from('quotation_item_details').select('*').eq('quotation_id', conversionIntent.id),
          ]);
          if (!head) return;
          setDocMode('sales');
          setPaymentType('CASH');
          setConvertingQuotationId(head.id);
          setConvertingOrderId(null);
          setConvertingWebsiteEnquiryId(null);
          setSalesOrderAdvance(0);
          setCustomerName(head.customer_name || '');
          setCustomerMobile(head.customer_mobile || '');
          setAgentMobile(head.agent_mobile || '');
          setCustomerGst(head.gst_number || '');
          setRemark(head.remark || '');
          setCart(
            (items || []).map((it: Record<string, unknown>, idx: number) => {
              const st = stockMap.get(String(it.item_code));
              return {
                uid: `${it.item_code}-${idx}-${Date.now()}`,
                item_code: String(it.item_code || ''),
                item_name: String(it.item_name || ''),
                hsn_code: String(it.hsn_code || st?.hsn_code || ''),
                gst_percent: Number(it.gst_percent || st?.gst_percent || 0),
                quantity: Number(it.quantity || 1),
                priceType: '1',
                price: Number(it.price || 0),
                discount_percent: Number(it.discount_percent || 0),
                price_gst: Number(it.sales_price_gst || 0),
                landing: Number(st?.landing || 0),
                available: Number(st?.balance || 0),
                department: String(st?.department || 'ALL'),
                price1: Number(st?.price1 || 0),
                price2: Number(st?.price2 || 0),
                price3: Number(st?.price3 || 0),
                purchase_price_gst: Number(st?.purchase_price_gst || 0),
              };
            })
          );
          toast(`Loaded Quotation #${head.quotation_number}`, 'info');
        } else if (conversionIntent.kind === 'sales_order') {
          const [{ data: head }, { data: items }] = await Promise.all([
            sb.from('sales_order_details').select('*').eq('id', conversionIntent.id).single(),
            sb.from('sales_order_item_details').select('*').eq('sales_order_id', conversionIntent.id),
          ]);
          if (!head) return;
          setDocMode('sales');
          setPaymentType('ADVANCE CREDIT');
          setConvertingOrderId(head.id);
          setConvertingQuotationId(null);
          setConvertingWebsiteEnquiryId(null);
          setSalesOrderAdvance(Number(head.advance_amount || 0));
          setPaidAmountInput('0');
          setCustomerName(head.customer_name || '');
          setCustomerMobile(head.customer_mobile || '');
          setAgentMobile(head.agent_mobile || '');
          setCustomerGst(head.gst_number || '');
          setConvertingOrderItems(
            (items || []).map((it: Record<string, unknown>) => ({
              id: Number(it.id),
              item_code: String(it.item_code || ''),
              quantity: Number(it.quantity || 0),
              sales_price_gst: Number(it.sales_price_gst || 0),
            }))
          );
          setCart(
            (items || []).map((it: Record<string, unknown>, idx: number) => {
              const st = stockMap.get(String(it.item_code));
              return {
                uid: `${it.item_code}-${idx}-${Date.now()}`,
                item_code: String(it.item_code || ''),
                item_name: String(it.item_name || ''),
                hsn_code: String(it.hsn_code || st?.hsn_code || ''),
                gst_percent: Number(it.gst_percent || st?.gst_percent || 0),
                quantity: Number(it.quantity || 1),
                priceType: '1',
                price: Number(it.price || 0),
                discount_percent: Number(it.discount_percent || 0),
                price_gst: Number(it.sales_price_gst || 0),
                landing: Number(st?.landing || 0),
                available: Number(st?.balance || 0),
                department: String(st?.department || 'ALL'),
                price1: Number(st?.price1 || 0),
                price2: Number(st?.price2 || 0),
                price3: Number(st?.price3 || 0),
                purchase_price_gst: Number(st?.purchase_price_gst || 0),
              };
            })
          );
          toast(`Loaded Sales Order #${head.order_number} (Adv: ${formatINR(head.advance_amount)})`, 'info');
        } else if (conversionIntent.kind === 'website_enquiry') {
          const { data: enquiry, error: enqErr } = await sb
            .from('website_enquiries')
            .select('*')
            .eq('id', conversionIntent.id)
            .maybeSingle();
          if (enqErr || !enquiry) {
            toast('Website order not found.', 'error');
            return;
          }
          if (String(enquiry.status || '').trim().toLowerCase() === 'converted') {
            toast('This website order has already been converted.', 'info');
            return;
          }
          setDocMode('sales');
          setPaymentType('CASH');
          setConvertingWebsiteEnquiryId(Number(enquiry.id));
          setConvertingQuotationId(null);
          setConvertingOrderId(null);
          setSalesOrderAdvance(0);
          setPaidAmountInput('0');

          const rawDigits = String(enquiry.mobile || '').replace(/\D/g, '');
          const cleanMob = rawDigits.length > 10 && rawDigits.startsWith('91') ? rawDigits.slice(-10) : rawDigits;
          let parsedAddr = '';
          String(enquiry.note || '').split(/\r?\n/).forEach((line: string) => {
            const t = line.trim();
            if (/^address\s*:/i.test(t)) parsedAddr = t.replace(/^address\s*:/i, '').trim();
          });

          setCustomerName(String(enquiry.customer_name || '').toUpperCase());
          setCustomerMobile(cleanMob);
          setCustomerAddress(parsedAddr.toUpperCase());

          const rawItems = Array.isArray(enquiry.items) ? enquiry.items : [];
          const expanded: { item_code: string; item_name: string; quantity: number; unitGst: number; forceGst: boolean }[] = [];
          rawItems.forEach((it: Record<string, unknown>) => {
            if (it && it.is_combo && Array.isArray(it.combo_items) && it.combo_items.length) {
              const comboQty = Math.max(1, Number(it.quantity || 1));
              const targetTotal = Math.max(0, Number(it.displayed_price || 0) * comboQty);
              const subs = (it.combo_items as Record<string, unknown>[]).map((ci) => {
                const code = String(ci.item_code || '').trim();
                const st = stockMap.get(code);
                const qty = Math.max(1, Number(ci.qty || 1)) * comboQty;
                const wUnit = Math.max(1, Number(ci.unit_price || st?.price1_gst || st?.price1 || 1));
                return { ci, st, qty, weight: wUnit * qty };
              });
              const totalW = subs.reduce((s, x) => s + x.weight, 0) || 1;
              let alloc = 0;
              subs.forEach((sr, i) => {
                const isLast = i === subs.length - 1;
                const lineAmt = isLast
                  ? Math.max(0, Math.round((targetTotal - alloc) * 100) / 100)
                  : Math.round(targetTotal * (sr.weight / totalW) * 100) / 100;
                alloc += lineAmt;
                expanded.push({
                  item_code: String(sr.ci.item_code || sr.st?.item_code || ''),
                  item_name: String(sr.ci.item_name || sr.st?.item_name || ''),
                  quantity: sr.qty,
                  unitGst: sr.qty > 0 ? lineAmt / sr.qty : lineAmt,
                  forceGst: true,
                });
              });
            } else {
              expanded.push({
                item_code: String(it.item_code || ''),
                item_name: String(it.item_name || ''),
                quantity: Math.max(1, Number(it.quantity || 1)),
                unitGst: Number(it.displayed_price || 0),
                forceGst: false,
              });
            }
          });

          setCart(
            expanded.map((it, idx) => {
              const st = stockMap.get(it.item_code);
              const gst = Number(st?.gst_percent || 0);
              const pGst = it.forceGst
                ? Number(it.unitGst.toFixed(2))
                : Number(st?.price1_gst || (Number(st?.price1 || it.unitGst || 0) * (1 + gst / 100)));
              const basePrice = Number((pGst / (1 + gst / 100)).toFixed(2));
              return {
                uid: `${it.item_code || 'web'}-${idx}-${Date.now()}`,
                item_code: st?.item_code || it.item_code,
                item_name: st?.item_name || it.item_name,
                hsn_code: String(st?.hsn_code || ''),
                gst_percent: gst,
                quantity: it.quantity,
                priceType: '1',
                price: basePrice,
                discount_percent: 0,
                price_gst: pGst,
                landing: Number(st?.landing || 0),
                available: Number(st?.balance || 0),
                department: String(st?.department || 'ALL'),
                price1: Number(st?.price1 || 0),
                price1_gst: Number(st?.price1_gst || 0),
                price2: Number(st?.price2 || 0),
                price2_gst: Number(st?.price2_gst || 0),
                price3: Number(st?.price3 || 0),
                price3_gst: Number(st?.price3_gst || 0),
                purchase_price_gst: Number(st?.purchase_price_gst || 0),
              };
            })
          );
          const payMsg =
            enquiry.payment_status === 'paid_verified'
              ? ' (PAID VERIFIED)'
              : enquiry.payment_status === 'pending_verification'
              ? ' (Customer Paid — Verify in PhonePe/GPay)'
              : '';
          toast(`Loaded Website Order #${enquiry.id}${payMsg}`, 'success');
        }
        onClearConversion?.();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Conversion load failed', 'error');
      }
    })();
  }, [conversionIntent, stockItems, onClearConversion, toast]);

  // Handle Edit Existing Document Intent (from Reports: Sales, Sales+Pack, Quotation, Sales Order)
  useEffect(() => {
    if (!editIntent || !stockItems.length) return;
    (async () => {
      try {
        const stockMap = new Map(stockItems.map((s) => [s.item_code, s]));
        const { mode, id } = editIntent;

        const mapRowsToCart = (rows: Record<string, unknown>[]): BillCartItem[] =>
          rows
            .map((it, idx) => {
              const st = stockMap.get(String(it.item_code));
              const qty = Number(it.quantity || 1);
              const gst = Number(it.gst_percent ?? st?.gst_percent ?? 0);
              const priceGst = Number(it.sales_price_gst || it.price || 0);
              const baseExcl = Number(it.price || 0) || (1 + gst / 100 > 0 ? Number((priceGst / (1 + gst / 100)).toFixed(4)) : priceGst);
              return {
                uid: `edit-${it.item_code}-${idx}-${Date.now()}`,
                item_code: String(it.item_code || ''),
                item_name: String(it.item_name || ''),
                hsn_code: String(it.hsn_code || st?.hsn_code || ''),
                gst_percent: gst,
                quantity: qty,
                original_qty: qty,
                priceType: '1' as const,
                price: baseExcl,
                discount_percent: Number(it.discount_percent || 0),
                price_gst: priceGst,
                landing: Number(st?.landing || 0),
                available: Number(st?.balance || 0),
                department: String(st?.department || 'ALL'),
                price1: Number(st?.price1 || 0),
                price1_gst: Number(st?.price1_gst || 0),
                price2: Number(st?.price2 || 0),
                price2_gst: Number(st?.price2_gst || 0),
                price3: Number(st?.price3 || 0),
                price3_gst: Number(st?.price3_gst || 0),
                purchase_price_gst: Number(st?.purchase_price_gst || 0),
              };
            })
            .reverse();

        if (mode === 'sales') {
          const [{ data: head }, { data: items }] = await Promise.all([
            sb.from('sales_details').select('*').eq('id', id).single(),
            sb.from('sales_item_details').select('*').eq('sales_id', id).order('id', { ascending: true }),
          ]);
          if (!head) throw new Error('Sales bill not found.');
          const docNo = `${head.series_code || 'W'}-${head.sales_number || head.id}`;
          setDocMode('sales');
          setSeriesCode(String(head.series_code || 'W'));
          setBillDate(String(head.bill_date || todayISO()).split('T')[0]);
          setCustomerName(String(head.customer_name || ''));
          setCustomerMobile(String(head.customer_mobile || ''));
          setAgentMobile(String(head.agent_mobile || ''));
          setCustomerGst(String(head.gst_number || ''));
          setCustomerAddress(String(head.address || ''));
          setSalesman(String(head.salesman || profile?.full_name || ''));
          setPaymentType(
            head.payment_type === 'CREDIT' || head.payment_type === 'ADVANCE CREDIT' ? head.payment_type : 'CASH'
          );
          setPaidAmountInput(head.paid_amount !== undefined && head.paid_amount !== null ? String(head.paid_amount) : '');
          setRemark('');
          setCart(mapRowsToCart((items || []) as Record<string, unknown>[]));
          setEditingDoc({ mode: 'sales', id: head.id, docNumber: docNo });
          setShowHeaderPanel(true);
          toast(`Editing Sales Bill ${docNo}`, 'info');
        } else if (mode === 'sales_pack') {
          const [{ data: packHead }, { data: packItems }] = await Promise.all([
            sb.from('sales_packing_details').select('*').eq('id', id).single(),
            sb.from('sales_packing_item_details').select('*').eq('packing_id', id).order('id', { ascending: true }),
          ]);
          if (!packHead) throw new Error('Sales + Packing bill not found.');
          let linkedSale: Record<string, unknown> | null = null;
          if (packHead.sales_id) {
            const { data: sData } = await sb.from('sales_details').select('*').eq('id', packHead.sales_id).maybeSingle();
            linkedSale = (sData as Record<string, unknown> | null) || null;
          }
          const docNo = `${packHead.series_code || 'W'}-${packHead.packing_number || packHead.id}`;
          setDocMode('sales_pack');
          setSeriesCode(String(packHead.series_code || 'W'));
          setBillDate(String(packHead.packing_date || linkedSale?.bill_date || todayISO()).split('T')[0]);
          setCustomerName(String(packHead.customer_name || linkedSale?.customer_name || ''));
          setCustomerMobile(String(packHead.customer_mobile || linkedSale?.customer_mobile || ''));
          setAgentMobile(String(packHead.agent_mobile || linkedSale?.agent_mobile || ''));
          setCustomerGst(String(packHead.gst_number || linkedSale?.gst_number || ''));
          setCustomerAddress(String(linkedSale?.address || ''));
          setSalesman('VAJRA');
          const pt = String(linkedSale?.payment_type || 'CASH');
          setPaymentType(pt === 'CREDIT' || pt === 'ADVANCE CREDIT' ? pt : 'CASH');
          setPaidAmountInput(
            linkedSale?.paid_amount !== undefined && linkedSale?.paid_amount !== null ? String(linkedSale.paid_amount) : ''
          );
          setRemark('');
          setCart(mapRowsToCart((packItems || []) as Record<string, unknown>[]));
          setEditingDoc({
            mode: 'sales_pack',
            id: packHead.id,
            linkedSalesId: packHead.sales_id ? Number(packHead.sales_id) : undefined,
            docNumber: docNo,
          });
          setShowHeaderPanel(true);
          toast(`Editing Sales+Pack ${docNo}`, 'info');
        } else if (mode === 'quotation') {
          const [{ data: head }, { data: items }] = await Promise.all([
            sb.from('quotation_details').select('*').eq('id', id).single(),
            sb.from('quotation_item_details').select('*').eq('quotation_id', id).order('id', { ascending: true }),
          ]);
          if (!head) throw new Error('Quotation not found.');
          const docNo = `${head.series_code || 'W'}-Q${head.quotation_number || head.id}`;
          setDocMode('quotation');
          setSeriesCode(String(head.series_code || 'W'));
          setBillDate(String(head.quotation_date || todayISO()).split('T')[0]);
          setCustomerName(String(head.customer_name || ''));
          setCustomerMobile(String(head.customer_mobile || ''));
          setAgentMobile(String(head.agent_mobile || ''));
          setCustomerGst(String(head.gst_number || ''));
          setCustomerAddress('');
          setSalesman(String(head.salesman || profile?.full_name || ''));
          setRemark(String(head.remark || ''));
          setPaymentType('CASH');
          setPaidAmountInput('');
          setCart(mapRowsToCart((items || []) as Record<string, unknown>[]));
          setEditingDoc({ mode: 'quotation', id: head.id, docNumber: docNo });
          setShowHeaderPanel(true);
          toast(`Editing Quotation ${docNo}`, 'info');
        } else if (mode === 'sales_order') {
          const [{ data: head }, { data: items }] = await Promise.all([
            sb.from('sales_order_details').select('*').eq('id', id).single(),
            sb.from('sales_order_item_details').select('*').eq('sales_order_id', id).order('id', { ascending: true }),
          ]);
          if (!head) throw new Error('Sales Order not found.');
          const docNo = `${head.series_code || 'W'}-SO${head.order_number || head.id}`;
          setDocMode('sales_order');
          setSeriesCode(String(head.series_code || 'W'));
          setBillDate(String(head.order_date || todayISO()).split('T')[0]);
          setCustomerName(String(head.customer_name || ''));
          setCustomerMobile(String(head.customer_mobile || ''));
          setAgentMobile(String(head.agent_mobile || ''));
          setCustomerGst(String(head.gst_number || ''));
          setCustomerAddress('');
          setSalesman(String(head.salesman || profile?.full_name || ''));
          setPaymentType('CREDIT');
          setPaidAmountInput(head.advance_amount !== undefined && head.advance_amount !== null ? String(head.advance_amount) : '');
          setRemark('');
          setCart(mapRowsToCart((items || []) as Record<string, unknown>[]));
          setEditingDoc({ mode: 'sales_order', id: head.id, docNumber: docNo });
          setShowHeaderPanel(true);
          toast(`Editing Sales Order ${docNo}`, 'info');
        }
        onClearEdit?.();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load document for editing', 'error');
        onClearEdit?.();
      }
    })();
  }, [editIntent, stockItems, onClearEdit, profile?.full_name, toast]);

  // Mobile number lookup against saved customers (Old Customer detection + live suggestions)
  const matchedOldCustomer = useMemo(() => {
    const clean10 = normalizeMobile10(customerMobile);
    if (clean10.length !== 10) return null;
    return customers.find((c) => normalizeMobile10(c.mobile) === clean10) || null;
  }, [customerMobile, customers]);

  const mobileCustomerMatches = useMemo(() => {
    const digits = customerMobile.replace(/\D/g, '');
    if (digits.length < 3) return [];
    const out: CustomerRow[] = [];
    for (let i = 0; i < customers.length; i++) {
      const c = customers[i];
      const mobDigits = String(c.mobile || '').replace(/\D/g, '');
      if (mobDigits.includes(digits)) {
        out.push(c);
        if (out.length >= 8) break;
      }
    }
    return out;
  }, [customerMobile, customers]);

  const applyCustomerMobileChange = useCallback(
    (rawVal: string) => {
      const cleaned = rawVal.replace(/[^0-9]/g, '').slice(0, 12);
      customerMobileRef.current = cleaned;
      setCustomerMobile(cleaned);
      setShowCustDrop(true);
      const clean10 = normalizeMobile10(cleaned);
      if (clean10.length === 10) {
        const found = customers.find((c) => normalizeMobile10(c.mobile) === clean10);
        if (found) {
          setCustomerName((found.name || '').toUpperCase());
          setCustomerAddress((found.address || '').toUpperCase());
          setCustomerGst((found.gst_number || '').toUpperCase());
          setShowCustDrop(false);
          playKeySound('success');
        }
      }
    },
    [customers]
  );

  const pickExistingCustomer = useCallback((c: CustomerRow) => {
    customerMobileRef.current = c.mobile || '';
    setCustomerMobile(c.mobile || '');
    setCustomerName((c.name || '').toUpperCase());
    setCustomerAddress((c.address || '').toUpperCase());
    setCustomerGst((c.gst_number || '').toUpperCase());
    setShowCustDrop(false);
    setActiveCustomerField(null);
    playKeySound('success');
  }, []);

  // Pre-index stock items ONCE when loaded so keystroke search does zero string allocations!
  const indexedStock = useMemo(
    () =>
      stockItems.map((item) => {
        const codeLower = (item.item_code || '').toLowerCase();
        const barcodeLower = (item.barcode || '').toLowerCase();
        return {
          item,
          codeLower,
          barcodeLower,
          hay: `${codeLower} ${(item.item_name || '').toLowerCase()} ${barcodeLower}`,
          hasStock: Number(item.balance || 0) > 0,
        };
      }),
    [stockItems]
  );

  // Defer search filtering so keystrokes appear in <1ms with zero input lag even on older Android phones!
  const deferredItemQuery = useDeferredValue(itemQuery);

  // Fast 3-bucket early-exit search (no full .sort() over thousands of items!)
  const filteredStock = useMemo(() => {
    const q = deferredItemQuery.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const tLen = tokens.length;
    const hideZeroStock = docMode === 'sales' && !overStockUnlocked;
    const LIMIT = 14;

    const exact: StockBalanceRow[] = [];
    const prefix: StockBalanceRow[] = [];
    const other: StockBalanceRow[] = [];

    for (let i = 0; i < indexedStock.length; i++) {
      const entry = indexedStock[i];
      if (hideZeroStock && !entry.hasStock) continue;

      let ok = true;
      for (let t = 0; t < tLen; t++) {
        if (!entry.hay.includes(tokens[t])) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      if (entry.codeLower === q || entry.barcodeLower === q) {
        exact.push(entry.item);
        if (exact.length >= LIMIT) break;
      } else if (entry.codeLower.startsWith(q)) {
        if (prefix.length < LIMIT) prefix.push(entry.item);
      } else if (other.length < LIMIT) {
        other.push(entry.item);
      }
    }

    return [...exact, ...prefix, ...other].slice(0, LIMIT);
  }, [deferredItemQuery, indexedStock, docMode, overStockUnlocked]);

  const getTierPriceForMode = useCallback(
    (item: StockBalanceRow, tier: '1' | '2' | '3' | 'L', mode: 'incl' | 'excl'): number => {
      const gst = Number(item.gst_percent || 0);
      const gstMult = 1 + gst / 100;
      if (mode === 'excl') {
        if (tier === '1') {
          const base = Number(item.price1 || 0) || (gstMult > 0 ? Number(item.price1_gst || 0) / gstMult : 0);
          return Number(base.toFixed(2));
        }
        if (tier === '2') {
          const base = Number(item.price2 || 0) || (gstMult > 0 ? Number(item.price2_gst || 0) / gstMult : 0);
          return Number(base.toFixed(2));
        }
        if (tier === '3') {
          const base = Number(item.price3 || 0) || (gstMult > 0 ? Number(item.price3_gst || 0) / gstMult : 0);
          return Number(base.toFixed(2));
        }
        const landIncl = isAdminOrOwner ? Number(item.landing || 0) : Number(item.purchase_price_gst || item.landing || 0);
        return Number((gstMult > 0 ? landIncl / gstMult : landIncl).toFixed(2));
      }
      if (tier === '1') return Number((item.price1_gst || Number(item.price1 || 0) * gstMult).toFixed(2));
      if (tier === '2') return Number((item.price2_gst || Number(item.price2 || 0) * gstMult).toFixed(2));
      if (tier === '3') return Number((item.price3_gst || Number(item.price3 || 0) * gstMult).toFixed(2));
      return Number((isAdminOrOwner ? item.landing || 0 : item.purchase_price_gst || item.landing || 0).toFixed(2));
    },
    [isAdminOrOwner]
  );

  const switchPriceInputMode = (nextMode: 'incl' | 'excl') => {
    if (nextMode === priceInputMode) return;
    setPriceInputMode(nextMode);
    setEditingCell(null);
    if (draftItem) {
      const gstMult = 1 + Number(draftItem.gst_percent || 0) / 100;
      const cur = Number(draftPrice);
      if (Number.isFinite(cur) && cur > 0 && gstMult > 0) {
        const converted = nextMode === 'excl' ? cur / gstMult : cur * gstMult;
        setDraftPrice(String(Number(converted.toFixed(2))));
      } else {
        setDraftPrice(String(getTierPriceForMode(draftItem, draftPriceType, nextMode)));
      }
      if (activeField === 'price') setReplaceNext(true);
    }
  };

  // Selecting an item from search -> open rapid entry bar + built-in POS Numpad on BLANK Qty!
  const pickDraftItem = useCallback((item: StockBalanceRow) => {
    setShowHeaderPanel(false);
    setActiveCustomerField(null);
    setShowCustDrop(false);
    setSearchKbOpen(false);
    setDraftItem(item);
    setDraftPriceType('1');
    setDraftQty(''); // BLANK!
    setDraftPrice(String(getTierPriceForMode(item, '1', priceInputMode)));
    setDraftDisc('');
    setItemQuery('');
    setActiveField('qty');
    setReplaceNext(false);
    // Dismiss mobile soft keyboard completely so ONLY our built-in POS Numpad with ENTER is shown!
    searchInputRef.current?.blur();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setTimeout(() => {
      draftPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }, [getTierPriceForMode, priceInputMode, setReplaceNext]);

  const handleDraftTierChange = (tier: '1' | '2' | '3' | 'L') => {
    if (!draftItem) return;
    setDraftPriceType(tier);
    setDraftPrice(String(getTierPriceForMode(draftItem, tier, priceInputMode)));
    if (activeField === 'price') setReplaceNext(true);
  };

  const commitDraftItem = useCallback(() => {
    if (!draftItem) return;
    const qty = Number(draftQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast('Enter quantity first.', 'error');
      setActiveField('qty');
      setReplaceNext(false);
      return;
    }

    const avail = Number(draftItem.balance || 0);
    if (docMode === 'sales' && !overStockUnlocked && qty > avail) {
      toast(`Insufficient stock (Available: ${avail})`, 'error');
      setActiveField('qty');
      setReplaceNext(true);
      return;
    }

    const enteredPrice = Number(draftPrice);
    if (!Number.isFinite(enteredPrice) || enteredPrice <= 0) {
      toast('Enter valid price > 0.', 'error');
      setActiveField('price');
      setReplaceNext(true);
      return;
    }

    const disc = Math.min(100, Math.max(0, Number(draftDisc || 0)));
    const gst = Number(draftItem.gst_percent || 0);
    const gstMult = 1 + gst / 100;
    let baseExclBeforeDisc = enteredPrice;
    let finalPriceGst = enteredPrice;
    if (priceInputMode === 'excl') {
      baseExclBeforeDisc = Number(enteredPrice.toFixed(4));
      finalPriceGst = Number((enteredPrice * gstMult * (1 - disc / 100)).toFixed(2));
    } else {
      finalPriceGst = Number((enteredPrice * (1 - disc / 100)).toFixed(2));
      baseExclBeforeDisc = gstMult > 0 ? Number((enteredPrice / gstMult).toFixed(4)) : enteredPrice;
    }

    const newItem: BillCartItem = {
      uid: `${draftItem.item_code}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      item_code: draftItem.item_code,
      item_name: draftItem.item_name,
      hsn_code: draftItem.hsn_code || '',
      gst_percent: gst,
      quantity: qty,
      priceType: draftPriceType,
      price: baseExclBeforeDisc,
      discount_percent: disc,
      price_gst: finalPriceGst,
      landing: Number(draftItem.landing || 0),
      available: avail,
      department: draftItem.department || 'ALL',
      price1: Number(draftItem.price1 || 0),
      price1_gst: Number(draftItem.price1_gst || 0),
      price2: Number(draftItem.price2 || 0),
      price2_gst: Number(draftItem.price2_gst || 0),
      price3: Number(draftItem.price3 || 0),
      price3_gst: Number(draftItem.price3_gst || 0),
      purchase_price_gst: Number(draftItem.purchase_price_gst || 0),
    };

    // Prepend newest item at top so user immediately sees it on small screens!
    setCart((prev) => [newItem, ...prev]);

    // Reset draft and jump cursor STRAIGHT back to Item Search (Built-in POS Keyboard or System Input)!
    setDraftItem(null);
    setDraftQty('');
    setDraftPrice('');
    setDraftDisc('');
    if (useBuiltInSearchKb) {
      setSearchKbOpen(true);
      setTimeout(() => {
        searchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    } else {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 30);
    }
  }, [draftItem, draftQty, draftPrice, draftDisc, draftPriceType, priceInputMode, docMode, overStockUnlocked, useBuiltInSearchKb, toast]);

  const handleSearchKbKey = useCallback(
    (key: string) => {
      if (key === 'BACK') {
        setItemQuery((q) => q.slice(0, -1));
      } else if (key === 'CLEAR') {
        setItemQuery('');
      } else if (key === 'SPACE') {
        setItemQuery((q) => (q.endsWith(' ') || !q ? q : `${q} `));
      } else if (key === 'HIDE') {
        setSearchKbOpen(false);
      } else if (key === 'ENTER') {
        if (filteredStock.length > 0) {
          pickDraftItem(filteredStock[0]);
        } else if (!itemQuery.trim()) {
          toast('Type item name or code first.', 'info');
        } else {
          toast('No matching item found.', 'error');
        }
      } else {
        setItemQuery((q) => q + key);
      }
    },
    [filteredStock, itemQuery, pickDraftItem, toast]
  );

  const handleNumpadKey = useCallback(
    (key: string) => {
      // Consume replace flag synchronously BEFORE React batches state so rapid 2nd/3rd taps NEVER overwrite tap 1!
      const shouldReplace = replaceOnNextKeyRef.current;
      if (shouldReplace) {
        replaceOnNextKeyRef.current = false;
        setReplaceOnNextKey(false);
      }

      const apply = (setter: React.Dispatch<React.SetStateAction<string>>) => {
        if (key === 'BACK') {
          if (shouldReplace) {
            setter('');
            return;
          }
          setter((prev) => prev.slice(0, -1));
          return;
        }
        if (key === 'CLEAR') {
          setter('');
          return;
        }
        setter((prev) => {
          const base = shouldReplace ? '' : prev;
          if (key === '.' && base.includes('.')) return base;
          return base + key;
        });
      };

      if (activeField === 'qty') apply(setDraftQty);
      else if (activeField === 'price') apply(setDraftPrice);
      else apply(setDraftDisc);
    },
    [activeField]
  );

  const handleNumpadEnter = useCallback(() => {
    if (activeField === 'qty') {
      const q = Number(draftQty);
      if (!Number.isFinite(q) || q <= 0) {
        toast('Enter quantity first.', 'error');
        return;
      }
      setActiveField('price');
      setReplaceNext(true);
    } else if (activeField === 'price') {
      const p = Number(draftPrice);
      if (!Number.isFinite(p) || p <= 0) {
        toast('Enter valid price > 0.', 'error');
        return;
      }
      if (stopAtDiscount) {
        setActiveField('disc');
        setReplaceNext(true);
      } else {
        commitDraftItem();
      }
    } else {
      commitDraftItem();
    }
  }, [activeField, draftQty, draftPrice, stopAtDiscount, commitDraftItem, toast, setReplaceNext]);

  // Support hardware/desktop/Bluetooth keyboards seamlessly while draftItem is open
  useEffect(() => {
    if (!draftItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleNumpadKey(e.key);
      } else if (e.key === '.') {
        e.preventDefault();
        handleNumpadKey('.');
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleNumpadKey('BACK');
      } else if (e.key === 'Delete') {
        e.preventDefault();
        handleNumpadKey('CLEAR');
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleNumpadEnter();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setDraftItem(null);
        if (useBuiltInSearchKb) {
          setSearchKbOpen(true);
        } else {
          setTimeout(() => searchInputRef.current?.focus(), 30);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draftItem, handleNumpadKey, handleNumpadEnter, useBuiltInSearchKb]);

  // Support hardware/desktop/Bluetooth keyboards seamlessly while Built-in Search Keyboard is open
  useEffect(() => {
    if (!useBuiltInSearchKb || !searchKbOpen || draftItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        handleSearchKbKey('BACK');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleSearchKbKey('ENTER');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setSearchKbOpen(false);
      } else if (e.key === ' ') {
        e.preventDefault();
        handleSearchKbKey('SPACE');
      } else if (e.key.length === 1) {
        e.preventDefault();
        handleSearchKbKey(e.key.toUpperCase());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [useBuiltInSearchKb, searchKbOpen, draftItem, handleSearchKbKey]);

  const computeCartTierPrices = (row: BillCartItem, tier: '1' | '2' | '3' | 'L') => {
    const gstMult = 1 + Number(row.gst_percent || 0) / 100;
    let rawIncl = 0;
    if (tier === '1') rawIncl = Number(row.price1_gst || Number(row.price1 || 0) * gstMult);
    else if (tier === '2') rawIncl = Number(row.price2_gst || Number(row.price2 || 0) * gstMult);
    else if (tier === '3') rawIncl = Number(row.price3_gst || Number(row.price3 || 0) * gstMult);
    else rawIncl = Number(isAdminOrOwner ? row.landing || 0 : row.purchase_price_gst || row.landing || 0);

    const disc = Number(row.discount_percent || 0);
    const priceGst = Number((rawIncl * (1 - disc / 100)).toFixed(2));
    const baseExcl = gstMult > 0 ? Number((rawIncl / gstMult).toFixed(4)) : rawIncl;
    return { priceType: tier, price: baseExcl, price_gst: priceGst };
  };

  const updateCartItem = (uid: string, patch: Partial<BillCartItem>) => {
    setCart((prev) =>
      prev.map((row) => {
        if (row.uid !== uid) return row;
        if (patch.priceType !== undefined) {
          return { ...row, ...computeCartTierPrices(row, patch.priceType) };
        }
        const next = { ...row, ...patch };
        if (patch.price_gst !== undefined) {
          const gstMult = 1 + next.gst_percent / 100;
          next.discount_percent = 0;
          next.price = gstMult > 0 ? Number((next.price_gst / gstMult).toFixed(4)) : next.price_gst;
        } else if (patch.price !== undefined) {
          const gstMult = 1 + next.gst_percent / 100;
          next.price_gst = Number((next.price * gstMult * (1 - next.discount_percent / 100)).toFixed(2));
        } else if (patch.discount_percent !== undefined) {
          const gstMult = 1 + next.gst_percent / 100;
          next.price_gst = Number((next.price * gstMult * (1 - next.discount_percent / 100)).toFixed(2));
        }
        return next;
      })
    );
  };

  const applyTierToAllCart = (tier: '1' | '2' | '3' | 'L') => {
    setCart((prev) => prev.map((row) => ({ ...row, ...computeCartTierPrices(row, tier) })));
    toast(`Switched all items to ${tier === 'L' ? 'Landing' : `Price ${tier}`}`, 'info');
  };

  const removeCartItem = (uid: string) => setCart((prev) => prev.filter((c) => c.uid !== uid));

  // Bill totals
  const exactTotal = useMemo(
    () => cart.reduce((sum, r) => sum + Number(r.quantity || 0) * Number(r.price_gst || 0), 0),
    [cart]
  );
  const roundedTotal = Math.round(exactTotal);
  const roundOff = Number((roundedTotal - exactTotal).toFixed(2));

  const effectivePaidAmount = useMemo(() => {
    if (docMode === 'quotation') return 0;
    if (docMode === 'sales_order') return Math.max(0, Number(paidAmountInput || 0));
    if (paymentType === 'CASH') return roundedTotal;
    if (paymentType === 'ADVANCE CREDIT') {
      const maxNow = Math.max(0, roundedTotal - salesOrderAdvance);
      return Math.min(maxNow, Math.max(0, Number(paidAmountInput || 0)));
    }
    return Math.min(roundedTotal, Math.max(0, Number(paidAmountInput || 0)));
  }, [docMode, paymentType, roundedTotal, paidAmountInput, salesOrderAdvance]);

  const balanceAmount = useMemo(() => {
    if (docMode === 'quotation') return 0;
    if (docMode === 'sales_order') return Math.max(0, roundedTotal - effectivePaidAmount);
    if (paymentType === 'CASH') return 0;
    if (paymentType === 'ADVANCE CREDIT') {
      return Math.max(0, roundedTotal - salesOrderAdvance - effectivePaidAmount);
    }
    return Math.max(0, roundedTotal - effectivePaidAmount);
  }, [docMode, paymentType, roundedTotal, effectivePaidAmount, salesOrderAdvance]);

  const resetForm = useCallback(() => {
    setCart([]);
    setDraftItem(null);
    setDraftQty('');
    setDraftPrice('');
    setDraftDisc('');
    setCustomerName('');
    setCustomerMobile('');
    setAgentMobile('');
    setCustomerGst('');
    setCustomerAddress('');
    setRemark('');
    setPaidAmountInput('');
    setSalesOrderAdvance(0);
    setConvertingQuotationId(null);
    setConvertingOrderId(null);
    setConvertingWebsiteEnquiryId(null);
    setConvertingOrderItems([]);
    setEditingDoc(null);
    setCustomerBalance(null);
    setPaymentType(docMode === 'sales_order' ? 'CREDIT' : 'CASH');
  }, [docMode]);

  const handleSave = async () => {
    if (saving) return;
    if (!cart.length) {
      toast('Add at least one item to the bill.', 'error');
      return;
    }

    // Preserve chronological order (oldest first) for printing & DB insert
    const orderedCart = [...cart].reverse();

    for (const row of orderedCart) {
      if (row.quantity <= 0) {
        toast(`Invalid quantity for ${row.item_name}`, 'error');
        return;
      }
      if (row.price_gst <= 0) {
        toast(`Selling price must be > 0 for ${row.item_name}`, 'error');
        return;
      }
      const effectiveAvail = row.available + (editingDoc ? Number(row.original_qty || 0) : 0);
      if (docMode === 'sales' && !overStockUnlocked && row.quantity > effectiveAvail) {
        toast(`Insufficient stock for ${row.item_name} (Avail: ${effectiveAvail})`, 'error');
        return;
      }
    }

    if (
      (docMode === 'sales' || docMode === 'sales_pack') &&
      (paymentType === 'CREDIT' || paymentType === 'ADVANCE CREDIT') &&
      !customerName.trim() &&
      !customerMobile.trim()
    ) {
      setShowHeaderPanel(true);
      toast('Customer name or mobile is required for Credit bills.', 'error');
      return;
    }

    setSaving(true);
    try {
      const cleanName = customerName.trim().toUpperCase();
      const cleanMob = normalizeMobile10(customerMobile) || customerMobile.trim();
      const cleanAgent = normalizeMobile10(agentMobile) || agentMobile.trim();
      const cleanGst = customerGst.trim().toUpperCase();
      const cleanAddr = customerAddress.trim().toUpperCase();
      const createdBy = profile?.full_name || 'USER';
      const activeSalesman = docMode === 'sales_pack' ? 'VAJRA' : salesman.trim().toUpperCase() || createdBy;

      if (cleanMob && cleanName) {
        const { data: existingCust } = await sb
          .from('customers')
          .select('customer_id')
          .eq('mobile', cleanMob)
          .maybeSingle();
        if (existingCust?.customer_id) {
          await sb
            .from('customers')
            .update({ name: cleanName, address: cleanAddr || undefined, gst_number: cleanGst || undefined })
            .eq('customer_id', existingCust.customer_id);
        } else {
          await sb.from('customers').insert({
            name: cleanName,
            mobile: cleanMob,
            address: cleanAddr || null,
            gst_number: cleanGst || null,
          });
        }
      }

      const upsertAutoReceipt = async (
        headerId: number,
        refType: string,
        billNoLabel: string,
        amount: number,
        remarkText: string,
        deleteTypes?: string[]
      ) => {
        const typesToClear = deleteTypes && deleteTypes.length ? deleteTypes : [refType];
        await sb.from('cash_transactions').delete().in('reference_type', typesToClear).eq('reference_id', headerId);
        if (amount <= 0) return;
        await sb.from('cash_transactions').insert({
          voucher_no: `AUTO-${refType}-${headerId}-${billNoLabel.replace(/[^a-zA-Z0-9-]/g, '')}`,
          txn_date: billDate,
          txn_type: 'receipt',
          party_name: cleanName || 'CUSTOMER',
          customer_mobile: cleanMob || null,
          amount,
          remarks: remarkText,
          approval_status: 'approved',
          approved_by: 'AUTO',
          approved_at: new Date().toISOString(),
          reference_id: headerId,
          reference_type: refType,
        });
      };

      let savedDocNumber = '';
      let docTitle = 'GST INVOICE';

      if (docMode === 'sales' || docMode === 'sales_pack') {
        const isEditing = Boolean(editingDoc && (editingDoc.mode === 'sales' || editingDoc.mode === 'sales_pack'));
        const targetSaleId = editingDoc?.mode === 'sales_pack' ? editingDoc.linkedSalesId : editingDoc?.id;
        let saleRow: Record<string, unknown> | null = null;

        if (isEditing && targetSaleId) {
          const { data: updatedSale, error: saleErr } = await sb
            .from('sales_details')
            .update({
              bill_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              address: cleanAddr || null,
              invoice_date: billDate,
              invoice_amount: roundedTotal,
              payment_type: paymentType,
              paid_amount: effectivePaidAmount,
              balance_amount: balanceAmount,
              salesman: activeSalesman,
              round_off: roundOff,
            })
            .eq('id', targetSaleId)
            .select('*')
            .single();
          if (saleErr || !updatedSale) throw new Error(saleErr?.message || 'Failed to update sale header.');
          saleRow = updatedSale as Record<string, unknown>;

          const { error: delItemsErr } = await sb.from('sales_item_details').delete().eq('sales_id', targetSaleId);
          if (delItemsErr) throw new Error(delItemsErr.message);
        } else {
          const { data: insertedSale, error: saleErr } = await sb
            .from('sales_details')
            .insert({
              series_code: seriesCode,
              bill_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              address: cleanAddr || null,
              invoice_date: billDate,
              invoice_amount: roundedTotal,
              payment_type: paymentType,
              paid_amount: effectivePaidAmount,
              balance_amount: balanceAmount,
              salesman: activeSalesman,
              created_by: createdBy,
              round_off: roundOff,
            })
            .select('*')
            .single();
          if (saleErr || !insertedSale) throw new Error(saleErr?.message || 'Failed to save sale header.');
          saleRow = insertedSale as Record<string, unknown>;
        }

        const saleIdNum = Number(saleRow.id);
        const itemPayload = orderedCart.map((r) => ({
          sales_id: saleIdNum,
          item_code: r.item_code,
          item_name: r.item_name,
          quantity: r.quantity,
          price: r.price,
          discount_percent: r.discount_percent,
          sales_price: Number((r.price * (1 - r.discount_percent / 100)).toFixed(4)),
          sales_price_gst: r.price_gst,
          hsn_code: r.hsn_code || null,
          gst_percent: r.gst_percent,
        }));
        const { error: itemsErr } = await sb.from('sales_item_details').insert(itemPayload);
        if (itemsErr) throw new Error(itemsErr.message);

        savedDocNumber = `${saleRow.series_code}-${saleRow.sales_number}`;

        if (docMode === 'sales_pack') {
          docTitle = 'SALES + PACKING BILL';
          let packIdNum = 0;
          if (editingDoc?.mode === 'sales_pack') {
            const { data: updPack, error: packErr } = await sb
              .from('sales_packing_details')
              .update({
                packing_date: billDate,
                customer_name: cleanName,
                customer_mobile: cleanMob,
                agent_mobile: cleanAgent || null,
                gst_number: cleanGst || null,
                packing_amount: roundedTotal,
                salesman: 'VAJRA',
              })
              .eq('id', editingDoc.id)
              .select('id, series_code, packing_number')
              .single();
            if (packErr || !updPack) throw new Error(packErr?.message || 'Failed to update packing header.');
            packIdNum = Number(updPack.id);
            savedDocNumber = `${updPack.series_code}-${updPack.packing_number}`;
            await sb.from('sales_packing_item_details').delete().eq('packing_id', packIdNum);
          } else {
            const { data: packRow, error: packErr } = await sb
              .from('sales_packing_details')
              .insert({
                sales_id: saleIdNum,
                series_code: saleRow.series_code,
                packing_number: saleRow.sales_number,
                packing_date: billDate,
                customer_name: cleanName,
                customer_mobile: cleanMob,
                agent_mobile: cleanAgent || null,
                gst_number: cleanGst || null,
                packing_amount: roundedTotal,
                salesman: 'VAJRA',
              })
              .select('id')
              .single();
            if (packErr || !packRow) throw new Error(packErr?.message || 'Failed to save packing header.');
            packIdNum = Number(packRow.id);
          }

          const packItems = orderedCart.map((r) => ({
            packing_id: packIdNum,
            item_code: r.item_code,
            item_name: r.item_name,
            quantity: r.quantity,
            price: r.price,
            discount_percent: r.discount_percent,
            sales_price_gst: r.price_gst,
            hsn_code: r.hsn_code || null,
            gst_percent: r.gst_percent,
          }));
          const { error: packItemsErr } = await sb.from('sales_packing_item_details').insert(packItems);
          if (packItemsErr) throw new Error(packItemsErr.message);
        }

        const isCreditSale = paymentType === 'CREDIT' || paymentType === 'ADVANCE CREDIT';
        if (isEditing || (isCreditSale && effectivePaidAmount > 0)) {
          const refType =
            paymentType === 'ADVANCE CREDIT'
              ? 'sales_order_conversion_receipt'
              : docMode === 'sales_pack'
              ? 'sales_pack_credit'
              : 'sales_credit';
          const rmk =
            paymentType === 'ADVANCE CREDIT'
              ? `Advance Credit receipt for converted Sales Order Bill ${savedDocNumber}`
              : docMode === 'sales_pack'
              ? `Credit paid for Sales + Packing Bill ${savedDocNumber}`
              : `Credit paid for Sales Bill ${savedDocNumber}`;
          await upsertAutoReceipt(
            saleIdNum,
            refType,
            savedDocNumber,
            isCreditSale ? effectivePaidAmount : 0,
            rmk,
            ['sales_credit', 'sales_pack_credit', 'sales_order_conversion_receipt']
          );
        }

        if (!isEditing && convertingQuotationId) {
          await sb.from('quotation_details').update({ converted: true }).eq('id', convertingQuotationId);
        }

        if (!isEditing && convertingWebsiteEnquiryId) {
          await sb.from('website_enquiries').update({ status: 'converted' }).eq('id', convertingWebsiteEnquiryId);
        }

        if (!isEditing && convertingOrderId) {
          let allDelivered = true;
          let remainingOrderTotal = 0;
          const deliveredByCode = new Map<string, number>();
          orderedCart.forEach((c) => deliveredByCode.set(c.item_code, (deliveredByCode.get(c.item_code) || 0) + c.quantity));

          for (const oi of convertingOrderItems) {
            const deliv = deliveredByCode.get(oi.item_code) || 0;
            const remQty = Math.max(0, oi.quantity - deliv);
            if (remQty <= 0.0001) {
              await sb.from('sales_order_item_details').delete().eq('id', oi.id);
            } else {
              allDelivered = false;
              remainingOrderTotal += remQty * oi.sales_price_gst;
              await sb.from('sales_order_item_details').update({ quantity: remQty }).eq('id', oi.id);
            }
          }

          const appliedAdv = Math.min(roundedTotal, salesOrderAdvance);
          const remAdv = Math.max(0, salesOrderAdvance - appliedAdv);
          const advExhausted = remAdv <= 0.005;

          if (allDelivered || advExhausted) {
            await sb
              .from('sales_order_details')
              .update({
                converted: true,
                status: advExhausted && !allDelivered ? 'closed' : 'converted',
                total_amount: 0,
                advance_amount: advExhausted ? 0 : remAdv,
                balance_amount: 0,
              })
              .eq('id', convertingOrderId);
          } else {
            const remTotalRounded = Math.round(remainingOrderTotal);
            await sb
              .from('sales_order_details')
              .update({
                converted: false,
                status: 'partially converted',
                total_amount: remTotalRounded,
                advance_amount: Math.min(remAdv, remTotalRounded),
                balance_amount: Math.max(0, remTotalRounded - remAdv),
              })
              .eq('id', convertingOrderId);
          }
        }
      } else if (docMode === 'quotation') {
        docTitle = 'QUOTATION';
        let qIdNum = 0;
        if (editingDoc?.mode === 'quotation') {
          const { data: updQ, error: qErr } = await sb
            .from('quotation_details')
            .update({
              quotation_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              total_amount: roundedTotal,
              remark: remark.trim() || null,
              salesman: activeSalesman,
            })
            .eq('id', editingDoc.id)
            .select('*')
            .single();
          if (qErr || !updQ) throw new Error(qErr?.message || 'Failed to update quotation.');
          qIdNum = Number(updQ.id);
          savedDocNumber = `${updQ.series_code || seriesCode}-Q${updQ.quotation_number}`;
          await sb.from('quotation_item_details').delete().eq('quotation_id', qIdNum);
        } else {
          const { data: qNo, error: qNoErr } = await sb.rpc('get_next_quotation_number', { p_series: seriesCode });
          if (qNoErr) throw new Error(qNoErr.message);

          const { data: qRow, error: qErr } = await sb
            .from('quotation_details')
            .insert({
              series_code: seriesCode,
              quotation_number: qNo,
              quotation_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              total_amount: roundedTotal,
              remark: remark.trim() || null,
              salesman: activeSalesman,
              created_by: createdBy,
            })
            .select('*')
            .single();
          if (qErr || !qRow) throw new Error(qErr?.message || 'Failed to save quotation.');
          qIdNum = Number(qRow.id);
          savedDocNumber = `${seriesCode}-Q${qNo}`;
        }

        const qItems = orderedCart.map((r) => ({
          quotation_id: qIdNum,
          item_code: r.item_code,
          item_name: r.item_name,
          quantity: r.quantity,
          price: r.price,
          discount_percent: r.discount_percent,
          sales_price: Number((r.price * (1 - r.discount_percent / 100)).toFixed(4)),
          sales_price_gst: r.price_gst,
          hsn_code: r.hsn_code || null,
          gst_percent: r.gst_percent,
        }));
        const { error: qiErr } = await sb.from('quotation_item_details').insert(qItems);
        if (qiErr) throw new Error(qiErr.message);
      } else if (docMode === 'sales_order') {
        docTitle = 'SALES ORDER';
        let soIdNum = 0;
        if (editingDoc?.mode === 'sales_order') {
          const { data: updSo, error: soErr } = await sb
            .from('sales_order_details')
            .update({
              order_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              total_amount: roundedTotal,
              payment_type: 'CREDIT',
              advance_amount: effectivePaidAmount,
              balance_amount: balanceAmount,
              salesman: activeSalesman,
            })
            .eq('id', editingDoc.id)
            .select('*')
            .single();
          if (soErr || !updSo) throw new Error(soErr?.message || 'Failed to update sales order.');
          soIdNum = Number(updSo.id);
          savedDocNumber = `${updSo.series_code || seriesCode}-SO${updSo.order_number}`;
          await sb.from('sales_order_item_details').delete().eq('sales_order_id', soIdNum);
        } else {
          const { data: soNo, error: soNoErr } = await sb.rpc('get_next_sales_order_number', { p_series: seriesCode });
          if (soNoErr) throw new Error(soNoErr.message);

          const { data: soRow, error: soErr } = await sb
            .from('sales_order_details')
            .insert({
              series_code: seriesCode,
              order_number: soNo,
              order_date: billDate,
              customer_name: cleanName,
              customer_mobile: cleanMob,
              agent_mobile: cleanAgent || null,
              gst_number: cleanGst || null,
              total_amount: roundedTotal,
              payment_type: 'CREDIT',
              advance_amount: effectivePaidAmount,
              balance_amount: balanceAmount,
              salesman: activeSalesman,
              created_by: createdBy,
            })
            .select('*')
            .single();
          if (soErr || !soRow) throw new Error(soErr?.message || 'Failed to save sales order.');
          soIdNum = Number(soRow.id);
          savedDocNumber = `${seriesCode}-SO${soNo}`;
        }

        const soItems = orderedCart.map((r) => ({
          sales_order_id: soIdNum,
          item_code: r.item_code,
          item_name: r.item_name,
          quantity: r.quantity,
          price: r.price,
          discount_percent: r.discount_percent,
          sales_price: Number((r.price * (1 - r.discount_percent / 100)).toFixed(4)),
          sales_price_gst: r.price_gst,
          hsn_code: r.hsn_code || null,
          gst_percent: r.gst_percent,
        }));
        const { error: soiErr } = await sb.from('sales_order_item_details').insert(soItems);
        if (soiErr) throw new Error(soiErr.message);

        if (Boolean(editingDoc) || effectivePaidAmount > 0) {
          await upsertAutoReceipt(
            soIdNum,
            'sales_order_advance',
            savedDocNumber,
            effectivePaidAmount,
            `Advance for Sales Order ${savedDocNumber}`,
            ['sales_order_advance']
          );
        }
        if (!editingDoc && convertingQuotationId) {
          await sb.from('quotation_details').update({ converted: true }).eq('id', convertingQuotationId);
        }
        if (!editingDoc && convertingWebsiteEnquiryId) {
          await sb.from('website_enquiries').update({ status: 'converted' }).eq('id', convertingWebsiteEnquiryId);
        }
      }

      playKeySound('success');
      toast(`${docTitle} ${savedDocNumber} ${editingDoc ? 'updated' : 'saved'}!`, 'success');

      setPrintDoc({
        title: docMode === 'sales_pack' ? 'PACKING BILL' : docTitle,
        docNumber: savedDocNumber,
        date: billDate,
        customerName: cleanName || 'WALK-IN CUSTOMER',
        customerMobile: cleanMob,
        customerGst: cleanGst,
        customerAddress: cleanAddr,
        paymentType: docMode === 'quotation' ? undefined : paymentType,
        paidAmount: docMode === 'quotation' ? undefined : effectivePaidAmount,
        balanceAmount: docMode === 'quotation' ? undefined : balanceAmount,
        salesman: activeSalesman,
        remark: remark.trim() || undefined,
        totalAmount: roundedTotal,
        roundOff,
        isSalesPack: docMode === 'sales_pack',
        items: orderedCart.map((r) => ({
          item_code: r.item_code,
          item_name: r.item_name,
          hsn_code: r.hsn_code,
          quantity: r.quantity,
          price: r.price,
          discount_percent: r.discount_percent,
          gst_percent: r.gst_percent,
          price_gst: r.price_gst,
          department: r.department,
        })),
      });

      resetForm();
      if (docMode === 'sales' || docMode === 'sales_pack') {
        sb.rpc('peek_next_sales_number', { p_series: seriesCode }).then(({ data }) => {
          if (data) setNextPreviewNo(`${seriesCode}-${data}`);
        });
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Auto-hide Built-in POS Keyboard Dock whenever any native <input>/<textarea>/<select>
  // (e.g. Customer Search, Name, Mobile, Paid Amount, Cart Row Edit) is focused — NEVER show 2 keyboards at once!
  useEffect(() => {
    const isNativeField = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type;
        return type !== 'checkbox' && type !== 'radio' && type !== 'range' && type !== 'button' && type !== 'submit';
      }
      return false;
    };
    const onFocusIn = (e: FocusEvent) => {
      if (isNativeField(e.target)) {
        setNativeInputFocused(true);
        setSearchKbOpen(false);
        setActiveCustomerField(null);
      }
    };
    const onFocusOut = () => {
      setTimeout(() => {
        if (!isNativeField(document.activeElement)) {
          setNativeInputFocused(false);
        }
      }, 60);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Report unsaved bill state so App.tsx can prompt "Do you want to exit?" on accidental Back / page switch
  useEffect(() => {
    const isDirty = cart.length > 0 || customerName.trim().length > 0 || customerMobile.trim().length > 0;
    onDirtyChange?.(isDirty);
  }, [cart.length, customerName, customerMobile, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // Route Built-in POS Keyboard keys cleanly between Customer Fields, Draft Item Numpad, and Item Search
  const handleDockSearchKey = useCallback(
    (key: string) => {
      if (activeCustomerField && activeCustomerField !== 'mobile') {
        const updateField = (setter: React.Dispatch<React.SetStateAction<string>>) => {
          if (key === 'BACK') setter((v) => v.slice(0, -1));
          else if (key === 'CLEAR') setter('');
          else if (key === 'SPACE') setter((v) => (v.endsWith(' ') || !v ? v : `${v} `));
          else setter((v) => v + key);
        };
        if (key === 'HIDE') {
          setActiveCustomerField(null);
          return;
        }
        if (key === 'ENTER') {
          if (activeCustomerField === 'name') {
            setActiveCustomerField('place');
          } else {
            setActiveCustomerField(null);
            setShowHeaderPanel(false);
            if (useBuiltInSearchKb) setSearchKbOpen(true);
          }
          return;
        }
        if (activeCustomerField === 'name') updateField(setCustomerName);
        else if (activeCustomerField === 'place') updateField(setCustomerAddress);
        else if (activeCustomerField === 'gst') updateField(setCustomerGst);
        else if (activeCustomerField === 'salesman') updateField(setSalesman);
        else if (activeCustomerField === 'remark') updateField(setRemark);
        return;
      }
      handleSearchKbKey(key);
    },
    [activeCustomerField, handleSearchKbKey, useBuiltInSearchKb]
  );

  const handleDockNumpadKey = useCallback(
    (key: string) => {
      if (activeCustomerField === 'mobile') {
        // Read synchronous ref so rapid 10-digit mobile tapping NEVER drops digits between React renders!
        const cur = customerMobileRef.current;
        if (key === 'BACK') {
          applyCustomerMobileChange(cur.slice(0, -1));
        } else if (key === 'CLEAR') {
          applyCustomerMobileChange('');
        } else if (key !== '.') {
          applyCustomerMobileChange(cur + key);
        }
        return;
      }
      handleNumpadKey(key);
    },
    [activeCustomerField, applyCustomerMobileChange, handleNumpadKey]
  );

  const handleDockNumpadEnter = useCallback(() => {
    if (activeCustomerField === 'mobile') {
      setShowCustDrop(false);
      if (matchedOldCustomer) {
        setActiveCustomerField(null);
        setShowHeaderPanel(false);
        if (useBuiltInSearchKb) setSearchKbOpen(true);
      } else {
        setActiveCustomerField('name');
      }
      return;
    }
    handleNumpadEnter();
  }, [activeCustomerField, matchedOldCustomer, useBuiltInSearchKb, handleNumpadEnter]);

  // Support hardware/desktop/Bluetooth keyboards while editing Customer fields in POS KB mode
  useEffect(() => {
    if (!useBuiltInSearchKb || !activeCustomerField) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (activeCustomerField === 'mobile') {
        if (e.key >= '0' && e.key <= '9') {
          e.preventDefault();
          handleDockNumpadKey(e.key);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          handleDockNumpadKey('BACK');
        } else if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          handleDockNumpadEnter();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setActiveCustomerField(null);
        }
      } else {
        if (e.key === 'Backspace') {
          e.preventDefault();
          handleDockSearchKey('BACK');
        } else if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          handleDockSearchKey('ENTER');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setActiveCustomerField(null);
        } else if (e.key === ' ') {
          e.preventDefault();
          handleDockSearchKey('SPACE');
        } else if (e.key.length === 1) {
          e.preventDefault();
          handleDockSearchKey(e.key.toUpperCase());
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [useBuiltInSearchKb, activeCustomerField, handleDockNumpadKey, handleDockNumpadEnter, handleDockSearchKey]);

  const anyBuiltInDockOpen =
    !nativeInputFocused &&
    (Boolean(activeCustomerField) || (useBuiltInSearchKb && searchKbOpen && !draftItem) || Boolean(draftItem));

  // Stable actions ref so memoized POSKeyboardDock NEVER re-renders on keystrokes!
  const kbActionsRef = useRef<POSKeyboardActions>({
    onSearchKey: handleDockSearchKey,
    onNumpadKey: handleDockNumpadKey,
    onNumpadEnter: handleDockNumpadEnter,
  });
  kbActionsRef.current.onSearchKey = handleDockSearchKey;
  kbActionsRef.current.onNumpadKey = handleDockNumpadKey;
  kbActionsRef.current.onNumpadEnter = handleDockNumpadEnter;

  // Measure the exact live pixel height of the bottom navigation bar so the fixed keyboard dock
  // sits pixel-perfect FLUSH right on top of Home | Billing | Cash | AI Photo | More on every phone!
  useEffect(() => {
    const measure = () => {
      const nav = document.querySelector('[data-vajra-bottom-nav="true"]');
      if (nav) {
        const rect = nav.getBoundingClientRect();
        setBottomNavHeight(rect.height > 0 ? Math.round(rect.height) : 0);
      } else {
        setBottomNavHeight(0);
      }
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anyBuiltInDockOpen]);

  return (
    <div className={`space-y-3 animate-in ${anyBuiltInDockOpen ? 'pb-80' : ''}`}>
      {/* Active Edit Mode Banner */}
      {editingDoc && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <div className="font-black text-amber-900">Editing {editingDoc.docNumber}</div>
            <div className="text-[11px] text-amber-800">Changes will update this existing bill directly.</div>
          </div>
          <button
            type="button"
            onClick={() => {
              resetForm();
              toast('Cancelled edit mode', 'info');
            }}
            className="px-2.5 py-1.5 rounded-xl bg-amber-200 hover:bg-amber-300 text-amber-950 font-extrabold text-[11px] shrink-0"
          >
            Cancel Edit
          </button>
        </div>
      )}

      {/* Compact Mode Switcher */}
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-4 gap-1">
        {(
          [
            { id: 'sales', label: 'Sales' },
            { id: 'quotation', label: 'Quotation' },
            { id: 'sales_order', label: 'Order' },
            { id: 'sales_pack', label: 'Sales+Pack' },
          ] as { id: DocMode; label: string }[]
        ).map((m) => {
          const disabled = (m.id === 'sales_pack' && isVajraRestricted) || Boolean(editingDoc && editingDoc.mode !== m.id);
          return (
            <button
              key={m.id}
              type="button"
              disabled={disabled}
              onClick={() => setDocMode(m.id)}
              className={`py-1.5 px-1 rounded-xl text-xs font-extrabold transition ${
                docMode === m.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              } disabled:opacity-40`}
            >
              {m.label}
            </button>
          );
        })}
      </div>

      {/* Live Stock Loading Progress Bar (shows % + loaded/remaining count!) */}
      {loadingCatalog && <LoadingProgressBar label="Loading Stock..." progress={stockProgress} compact />}

      {/* Collapsible Customer & Bill Header Switch Bar */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() =>
            setShowHeaderPanel((v) => {
              const next = !v;
              if (next) {
                setSearchKbOpen(false);
              } else {
                setActiveCustomerField(null);
                setShowCustDrop(false);
              }
              return next;
            })
          }
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <User className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-slate-900 truncate flex items-center gap-1.5">
                <span>{customerName || 'Walk-in Customer'}</span>
                <span className="text-[10px] font-bold text-slate-400">
                  • {editingDoc ? editingDoc.docNumber : nextPreviewNo}
                </span>
              </div>
              <div className="text-[10px] text-slate-500 flex items-center gap-2">
                <span>{customerMobile || billDate}</span>
                {customerBalance !== null && customerBalance !== 0 && (
                  <span className={customerBalance > 0 ? 'text-rose-600 font-extrabold' : 'text-emerald-600 font-extrabold'}>
                    {customerBalance > 0 ? `Due ${formatINR(customerBalance, false)}` : `Adv ${formatINR(Math.abs(customerBalance), false)}`}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-[10px] font-bold text-slate-600">
              {showHeaderPanel ? 'Hide' : 'Customer'}
            </span>
            {showHeaderPanel ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
          </div>
        </button>

        {showHeaderPanel && (
          <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-100 space-y-2.5">
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">Series</label>
                <select
                  value={seriesCode}
                  disabled={Boolean(editingDoc)}
                  onChange={(e) => setSeriesCode(e.target.value)}
                  className="w-full h-9 px-2 rounded-xl border border-slate-200 bg-slate-50 font-bold text-xs disabled:opacity-60"
                >
                  {seriesList.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">Bill Date</label>
                <input
                  type="date"
                  value={billDate}
                  onChange={(e) => setBillDate(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold"
                />
              </div>
            </div>

            {/* Single Mobile Number Lookup Field (Auto-detects Old Customer or keeps typed mobile for New Customer!) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10px] font-extrabold uppercase text-slate-500">Customer Mobile</label>
                {matchedOldCustomer ? (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
                    ✓ OLD CUSTOMER
                  </span>
                ) : normalizeMobile10(customerMobile).length === 10 ? (
                  <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[10px] font-black">
                    + NEW CUSTOMER
                  </span>
                ) : null}
              </div>

              {useBuiltInSearchKb ? (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftItem(null);
                      setSearchKbOpen(false);
                      setNativeInputFocused(false);
                      setActiveCustomerField('mobile');
                      setShowCustDrop(true);
                      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                    }}
                    className={`w-full h-10 px-3 pr-9 rounded-xl bg-slate-50 border-2 text-left flex items-center touch-manipulation transition ${
                      activeCustomerField === 'mobile'
                        ? 'border-blue-600 ring-2 ring-blue-500/20'
                        : 'border-slate-200'
                    }`}
                  >
                    {customerMobile ? (
                      <span className="text-sm font-black text-slate-900 inline-flex items-center max-w-full overflow-hidden">
                        <span className="whitespace-pre [word-spacing:0.18em]">{customerMobile}</span>
                        {activeCustomerField === 'mobile' && (
                          <span className="inline-block w-0.5 h-4 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                        )}
                      </span>
                    ) : (
                      <span className="text-xs font-semibold text-slate-400 inline-flex items-center">
                        {activeCustomerField === 'mobile' && (
                          <span className="inline-block w-0.5 h-4 bg-blue-600 mr-1 animate-pulse" />
                        )}
                        Enter 10-digit Mobile Number...
                      </span>
                    )}
                  </button>
                  {customerMobile && (
                    <button
                      type="button"
                      onClick={() => {
                        applyCustomerMobileChange('');
                        setCustomerName('');
                        setCustomerAddress('');
                        setCustomerGst('');
                        setActiveCustomerField('mobile');
                      }}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                      aria-label="Clear mobile"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ) : (
                <div className="relative">
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={customerMobile}
                    onFocus={() => setShowCustDrop(true)}
                    onChange={(e) => applyCustomerMobileChange(e.target.value)}
                    placeholder="Enter 10-digit Mobile Number..."
                    className="w-full h-10 px-3 pr-9 rounded-xl bg-slate-50 border border-slate-200 text-xs font-black"
                  />
                  {customerMobile && (
                    <button
                      type="button"
                      onClick={() => applyCustomerMobileChange('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}

              {/* Live Existing Customer Matches by Mobile */}
              {showCustDrop && mobileCustomerMatches.length > 0 && !matchedOldCustomer && (
                <div className="bg-white rounded-xl border border-slate-200 shadow-lg max-h-44 overflow-y-auto">
                  {mobileCustomerMatches.map((c) => (
                    <button
                      key={`${c.customer_id}-${c.mobile}`}
                      type="button"
                      onClick={() => pickExistingCustomer(c)}
                      className="w-full text-left px-3 py-2 hover:bg-blue-50 active:bg-blue-100 border-b border-slate-100 last:border-0 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900 truncate">{c.name}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {c.mobile}
                          {c.address ? ` • ${c.address}` : ''}
                        </div>
                      </div>
                      <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[9px] font-black shrink-0">
                        OLD
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Customer Name, Place, GSTIN & Salesman (Built-in POS Keyboard when POS KB is active!) */}
            {useBuiltInSearchKb ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDraftItem(null);
                    setSearchKbOpen(false);
                    setNativeInputFocused(false);
                    setShowCustDrop(false);
                    setActiveCustomerField('name');
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  }}
                  className={`h-9 px-2.5 rounded-xl bg-slate-50 border text-left flex items-center truncate touch-manipulation ${
                    activeCustomerField === 'name'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20'
                      : 'border-slate-200'
                  }`}
                >
                  {customerName ? (
                    <span className="text-xs font-extrabold uppercase text-slate-900 inline-flex items-center max-w-full overflow-hidden">
                      <span className="whitespace-pre [word-spacing:0.18em] truncate">{customerName}</span>
                      {activeCustomerField === 'name' && (
                        <span className="inline-block w-0.5 h-3.5 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400 font-semibold">Customer Name</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDraftItem(null);
                    setSearchKbOpen(false);
                    setNativeInputFocused(false);
                    setShowCustDrop(false);
                    setActiveCustomerField('place');
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  }}
                  className={`h-9 px-2.5 rounded-xl bg-slate-50 border text-left flex items-center truncate touch-manipulation ${
                    activeCustomerField === 'place'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20'
                      : 'border-slate-200'
                  }`}
                >
                  {customerAddress ? (
                    <span className="text-xs font-extrabold uppercase text-slate-900 inline-flex items-center max-w-full overflow-hidden">
                      <span className="whitespace-pre [word-spacing:0.18em] truncate">{customerAddress}</span>
                      {activeCustomerField === 'place' && (
                        <span className="inline-block w-0.5 h-3.5 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400 font-semibold">Place / Location</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDraftItem(null);
                    setSearchKbOpen(false);
                    setNativeInputFocused(false);
                    setShowCustDrop(false);
                    setActiveCustomerField('gst');
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  }}
                  className={`h-9 px-2.5 rounded-xl bg-slate-50 border text-left flex items-center truncate touch-manipulation ${
                    activeCustomerField === 'gst'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20'
                      : 'border-slate-200'
                  }`}
                >
                  {customerGst ? (
                    <span className="text-xs font-bold uppercase text-slate-900 inline-flex items-center max-w-full overflow-hidden">
                      <span className="whitespace-pre [word-spacing:0.18em] truncate">{customerGst}</span>
                      {activeCustomerField === 'gst' && (
                        <span className="inline-block w-0.5 h-3.5 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">GSTIN (Optional)</span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={docMode === 'sales_pack'}
                  onClick={() => {
                    setDraftItem(null);
                    setSearchKbOpen(false);
                    setNativeInputFocused(false);
                    setShowCustDrop(false);
                    setActiveCustomerField('salesman');
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  }}
                  className={`h-9 px-2.5 rounded-xl bg-slate-50 border text-left flex items-center truncate touch-manipulation disabled:opacity-60 ${
                    activeCustomerField === 'salesman'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20'
                      : 'border-slate-200'
                  }`}
                >
                  {salesman ? (
                    <span className="text-xs font-bold uppercase text-slate-900 inline-flex items-center max-w-full overflow-hidden">
                      <span className="whitespace-pre [word-spacing:0.18em] truncate">{salesman}</span>
                      {activeCustomerField === 'salesman' && (
                        <span className="inline-block w-0.5 h-3.5 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">Salesman</span>
                  )}
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value.toUpperCase())}
                  placeholder="Customer Name"
                  className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold uppercase"
                />
                <input
                  type="text"
                  value={customerAddress}
                  onChange={(e) => setCustomerAddress(e.target.value.toUpperCase())}
                  placeholder="Place / Location"
                  className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold uppercase"
                />
                <input
                  type="text"
                  value={customerGst}
                  onChange={(e) => setCustomerGst(e.target.value.toUpperCase())}
                  placeholder="GSTIN (Optional)"
                  className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs uppercase"
                />
                <input
                  type="text"
                  value={salesman}
                  disabled={docMode === 'sales_pack'}
                  onChange={(e) => setSalesman(e.target.value.toUpperCase())}
                  placeholder="Salesman"
                  className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs uppercase disabled:opacity-60"
                />
              </div>
            )}

            {docMode === 'quotation' &&
              (useBuiltInSearchKb ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraftItem(null);
                    setSearchKbOpen(false);
                    setNativeInputFocused(false);
                    setActiveCustomerField('remark');
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  }}
                  className={`w-full h-9 px-2.5 rounded-xl bg-slate-50 border text-left flex items-center truncate touch-manipulation ${
                    activeCustomerField === 'remark'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20'
                      : 'border-slate-200'
                  }`}
                >
                  {remark ? (
                    <span className="text-xs font-semibold text-slate-900 truncate">{remark}</span>
                  ) : (
                    <span className="text-xs text-slate-400">Quotation remark...</span>
                  )}
                </button>
              ) : (
                <input
                  type="text"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="Quotation remark..."
                  className="w-full h-9 px-2.5 rounded-xl border border-slate-200 text-xs"
                />
              ))}
          </div>
        )}
      </div>

      {/* RAPID-FIRE ITEM ENTRY BAR */}
      <div
        ref={searchCardRef}
        className="bg-white rounded-2xl border border-slate-200/90 p-2.5 sm:p-3 shadow-xs space-y-2 scroll-mt-2"
      >
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            {!loadingCatalog && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold">
                <Check className="w-3 h-3" />
                {stockItems.length.toLocaleString('en-IN')} stock
              </span>
            )}
            <button
              type="button"
              onClick={() => loadCatalog(true)}
              disabled={loadingCatalog}
              className="p-1 rounded-lg text-slate-400 hover:text-blue-600"
              title="Refresh stock"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap justify-end">
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => switchPriceInputMode('incl')}
                className={`px-2 py-0.5 rounded-md text-[10px] font-black transition ${
                  priceInputMode === 'incl' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600'
                }`}
              >
                Price+GST
              </button>
              <button
                type="button"
                onClick={() => switchPriceInputMode('excl')}
                className={`px-2 py-0.5 rounded-md text-[10px] font-black transition ${
                  priceInputMode === 'excl' ? 'bg-amber-500 text-white shadow-2xs' : 'text-slate-600'
                }`}
              >
                Price
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowSoundPanel((v) => !v)}
              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold flex items-center gap-1 transition ${
                kbVolume > 0.01 ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
              }`}
              title="Keyboard Sound Volume"
            >
              {kbVolume > 0.01 ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
              {kbVolume > 0.01 ? `${Math.round(kbVolume * 100)}%` : 'Mute'}
            </button>
            <button
              type="button"
              onClick={() => {
                setUseBuiltInSearchKb((prev) => {
                  const next = !prev;
                  if (next) {
                    searchInputRef.current?.blur();
                    if (!draftItem) setSearchKbOpen(true);
                  } else {
                    setSearchKbOpen(false);
                  }
                  return next;
                });
              }}
              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold flex items-center gap-1 transition ${
                useBuiltInSearchKb ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
              }`}
              title="Toggle Built-in POS Search Keyboard vs Phone System Keyboard"
            >
              <Keyboard className="w-3 h-3" />
              {useBuiltInSearchKb ? 'POS KB' : 'SYS KB'}
            </button>
            <button
              type="button"
              onClick={() => setStopAtDiscount((v) => !v)}
              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition ${
                stopAtDiscount ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'
              }`}
              title="When ON: Enter jumps Price → Disc% → Add"
            >
              Disc: {stopAtDiscount ? 'ON' : 'OFF'}
            </button>
            {isAdminOrOwner && docMode === 'sales' && (
              <button
                type="button"
                onClick={() => setOverStockUnlocked((v) => !v)}
                className={`px-2 py-0.5 rounded-lg text-[10px] font-bold flex items-center gap-1 ${
                  overStockUnlocked ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Unlock className="w-3 h-3" />
                {overStockUnlocked ? 'Stock Free' : 'Stock Lock'}
              </button>
            )}
          </div>
        </div>

        {/* Compact Keyboard Sound Volume & Style Panel (only shown when speaker button tapped) */}
        {showSoundPanel && (
          <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs animate-in">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const next = kbVolume > 0.01 ? 0 : 0.7;
                  setKbVolume(next);
                  setKeySoundVolume(next);
                  if (next > 0) playKeySound('key', next, kbSoundTheme);
                }}
                className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 shrink-0"
                aria-label="Toggle mute"
              >
                {kbVolume > 0.01 ? <Volume2 className="w-3.5 h-3.5 text-emerald-600" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(kbVolume * 100)}
                onChange={(e) => {
                  const v = Number(e.target.value) / 100;
                  setKbVolume(v);
                  setKeySoundVolume(v);
                }}
                onPointerUp={() => {
                  if (kbVolume > 0.01) playKeySound('key', kbVolume, kbSoundTheme);
                }}
                className="flex-1 accent-emerald-600 h-2 cursor-pointer"
              />
              <span className="font-black text-slate-700 w-9 text-right text-[11px]">
                {Math.round(kbVolume * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setShowSoundPanel(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold text-slate-500">Tone:</span>
              {(
                [
                  { id: 'water', label: '💧 Water Drop' },
                  { id: 'bubble', label: '🫧 Soft Pop' },
                  { id: 'click', label: '⌨️ Soft Click' },
                ] as { id: KeySoundTheme; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setKbSoundTheme(t.id);
                    setKeySoundTheme(t.id);
                    const v = kbVolume > 0.01 ? kbVolume : 0.7;
                    if (kbVolume <= 0.01) {
                      setKbVolume(v);
                      setKeySoundVolume(v);
                    }
                    playKeySound('key', v, t.id);
                  }}
                  className={`px-2 py-1 rounded-lg text-[10px] font-extrabold transition ${
                    kbSoundTheme === t.id
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-600'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Step 1: Item Search Box (Built-in POS Touch Keyboard OR System Keyboard) */}
        {useBuiltInSearchKb ? (
          <div className="space-y-2">
            {/* Tap-to-Search Display Box (NEVER opens OEM OS keyboard!) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowHeaderPanel(false);
                  setActiveCustomerField(null);
                  setShowCustDrop(false);
                  setDraftItem(null);
                  setNativeInputFocused(false);
                  setSearchKbOpen(true);
                  if (document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                  }
                  setTimeout(() => {
                    searchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }, 40);
                }}
                className={`w-full h-11 pl-9 pr-10 rounded-xl bg-slate-50 border-2 text-left flex items-center touch-manipulation transition ${
                  searchKbOpen && !draftItem
                    ? 'border-blue-600 ring-2 ring-blue-500/20'
                    : 'border-slate-200'
                }`}
              >
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                {itemQuery ? (
                  <span className="text-sm font-black text-slate-900 inline-flex items-center max-w-full overflow-x-auto no-scrollbar">
                    <span className="whitespace-pre [word-spacing:0.22em]">{itemQuery}</span>
                    {searchKbOpen && !draftItem && (
                      <span className="inline-block w-0.5 h-4 bg-blue-600 ml-0.5 shrink-0 animate-pulse" />
                    )}
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-slate-400 truncate inline-flex items-center">
                    {searchKbOpen && !draftItem && (
                      <span className="inline-block w-0.5 h-4 bg-blue-600 mr-1 animate-pulse" />
                    )}
                    {loadingCatalog
                      ? `Loading stock (${stockProgress.percent}%)...`
                      : 'Tap here to search item name or code...'}
                  </span>
                )}
              </button>
              {itemQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setItemQuery('');
                    setSearchKbOpen(true);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 touch-manipulation"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Live Matching Stock Items (opens cleanly in the upper screen while keyboard stays fixed at bottom!) */}
            {!draftItem && itemQuery.trim().length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200 shadow-md max-h-64 overflow-y-auto">
                {filteredStock.length === 0 ? (
                  <div className="py-3 text-center text-xs font-semibold text-slate-400">
                    No matching items for &ldquo;{itemQuery}&rdquo;
                  </div>
                ) : (
                  filteredStock.map((it, idx) => {
                    const bal = Number(it.balance || 0);
                    return (
                      <button
                        key={it.item_code}
                        type="button"
                        onClick={() => pickDraftItem(it)}
                        className={`w-full text-left px-3 py-2 hover:bg-blue-50 active:bg-blue-100 border-b border-slate-100 last:border-0 flex items-center justify-between gap-2 touch-manipulation ${
                          idx === 0 ? 'bg-blue-50/60' : ''
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 truncate">{it.item_name}</div>
                          <div className="text-[10px] text-slate-500">
                            {it.item_code} • GST {Number(it.gst_percent || 0)}%
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs font-black text-blue-700">{formatINR(it.price1_gst || it.price1)}</div>
                          <div className={`text-[10px] font-bold ${bal > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            Qty: {bal}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (filteredStock.length > 0) {
                pickDraftItem(filteredStock[0]);
              }
            }}
            className="relative"
          >
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              type="search"
              value={itemQuery}
              onFocus={() => setShowHeaderPanel(false)}
              onChange={(e) => setItemQuery(e.target.value)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.keyCode === 13) && filteredStock.length > 0) {
                  e.preventDefault();
                  pickDraftItem(filteredStock[0]);
                }
              }}
              enterKeyHint="search"
              placeholder={
                loadingCatalog
                  ? `Loading stock (${stockProgress.percent}%)...`
                  : 'Type item name, code or barcode & press Enter...'
              }
              className="w-full h-11 pl-9 pr-9 rounded-xl bg-slate-50 border-2 border-slate-200 text-sm font-semibold focus:border-blue-500 focus:outline-none"
            />
            {itemQuery && (
              <button
                type="button"
                onClick={() => {
                  setItemQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {filteredStock.length > 0 && (
              <div className="absolute z-30 left-0 right-0 mt-1 bg-white rounded-2xl border border-slate-200 shadow-2xl max-h-64 overflow-y-auto">
                {filteredStock.map((it, idx) => {
                  const bal = Number(it.balance || 0);
                  return (
                    <button
                      key={it.item_code}
                      type="button"
                      onClick={() => pickDraftItem(it)}
                      className={`w-full text-left px-3 py-2.5 hover:bg-blue-50 border-b border-slate-100 last:border-0 flex items-center justify-between gap-2 ${
                        idx === 0 ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-900 truncate">{it.item_name}</div>
                        <div className="text-[10px] text-slate-500">
                          {it.item_code} • GST {Number(it.gst_percent || 0)}%
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs font-black text-blue-700">{formatINR(it.price1_gst || it.price1)}</div>
                        <div className={`text-[10px] font-bold ${bal > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          Qty: {bal}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </form>
        )}

        {/* Step 2 -> 3 -> 4: Active Rapid Entry Panel + Built-in POS Numpad (NEVER triggers broken phone numeric keypad!) */}
        {draftItem && (
          <div
            ref={draftPanelRef}
            className="p-3 rounded-2xl bg-blue-50 border-2 border-blue-500/70 space-y-2.5 animate-in"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-black text-slate-900 truncate">{draftItem.item_name}</div>
                <div className="text-[10px] font-bold text-slate-600 flex items-center gap-2">
                  <span>{draftItem.item_code}</span>
                  <span className={Number(draftItem.balance || 0) > 0 ? 'text-emerald-700' : 'text-rose-600'}>
                    Stock: {Number(draftItem.balance || 0)}
                  </span>
                  <span>GST {Number(draftItem.gst_percent || 0)}%</span>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(['1', '2', '3', 'L'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleDraftTierChange(t)}
                    className={`px-2 py-0.5 rounded-lg text-[10px] font-black touch-manipulation ${
                      draftPriceType === t ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    {t === 'L' ? 'L' : `P${t}`}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const st = stockItems.find((s) => s.item_code === draftItem.item_code);
                    setQuickPoTarget({
                      item_code: draftItem.item_code,
                      item_name: draftItem.item_name,
                      available: Number(draftItem.balance || 0),
                      landing: Number(st?.landing || st?.purchase_price_gst || st?.purchase_price || 0),
                      minimum_qty: Number(st?.minimum_qty || 0),
                      maximum_qty: Number(st?.maximum_qty || 0),
                      billQty: Number(draftQty || 0),
                    });
                    setQuickPoQty('');
                    setQuickPoRemark('');
                  }}
                  title="Auto Reorder Purchase Order"
                  aria-label="Auto Reorder Purchase Order"
                  className="w-6 h-6 rounded-md border border-amber-500/70 bg-amber-950 text-amber-300 hover:bg-amber-500 hover:text-slate-950 text-[9px] font-black flex items-center justify-center shrink-0 transition"
                >
                  PO
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftItem(null);
                    if (useBuiltInSearchKb) setSearchKbOpen(true);
                    else setTimeout(() => searchInputRef.current?.focus(), 30);
                  }}
                  className="p-1 text-slate-500 hover:text-rose-600"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Active 3 Tap-to-Edit Display Fields (Buttons, NOT <input> — so OEM phone keypad NEVER covers the ENTER button!) */}
            <div className="grid grid-cols-3 gap-2">
              <div>
                <div className="text-[10px] font-extrabold uppercase text-blue-800 mb-0.5 flex items-center justify-between">
                  <span>1. Qty</span>
                  {activeField === 'qty' && <span className="text-blue-600">●</span>}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    searchInputRef.current?.blur();
                    setActiveField('qty');
                    setReplaceNext(false);
                  }}
                  className={`w-full h-11 px-2.5 rounded-xl bg-white font-black text-center text-base flex items-center justify-center touch-manipulation transition ${
                    activeField === 'qty'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20 text-slate-900'
                      : 'border border-slate-300 text-slate-800'
                  }`}
                >
                  {draftQty ? (
                    <span className="inline-flex items-center">
                      {activeField === 'qty' && replaceOnNextKey ? (
                        <span className="bg-blue-600 text-white px-1.5 py-0.5 rounded-md leading-none">{draftQty}</span>
                      ) : (
                        <span>{draftQty}</span>
                      )}
                      {activeField === 'qty' && !replaceOnNextKey && (
                        <span className="inline-block w-0.5 h-5 bg-blue-600 ml-0.5 animate-pulse" />
                      )}
                    </span>
                  ) : (
                    <span className="text-slate-400 font-semibold text-xs inline-flex items-center">
                      {activeField === 'qty' && (
                        <span className="inline-block w-0.5 h-4 bg-blue-600 mr-1 animate-pulse" />
                      )}
                      Enter Qty
                    </span>
                  )}
                </button>
              </div>

              <div>
                <div className="text-[10px] font-extrabold uppercase text-slate-700 mb-0.5 flex items-center justify-between">
                  <span>{priceInputMode === 'incl' ? '2. Price+GST' : '2. Price (Excl)'}</span>
                  {activeField === 'price' && <span className="text-blue-600">●</span>}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    searchInputRef.current?.blur();
                    setActiveField('price');
                    setReplaceNext(true);
                  }}
                  className={`w-full h-11 px-2 rounded-xl font-extrabold text-sm flex items-center justify-end touch-manipulation transition ${
                    activeField === 'price'
                      ? 'bg-white border-2 border-blue-600 ring-2 ring-blue-500/25 text-slate-900'
                      : 'bg-white border border-slate-300 text-slate-800'
                  }`}
                >
                  {draftPrice ? (
                    activeField === 'price' && replaceOnNextKey ? (
                      <span className="bg-blue-600 text-white px-1.5 py-0.5 rounded-md leading-none">
                        {draftPrice}
                      </span>
                    ) : (
                      <span className="inline-flex items-center">
                        <span>{draftPrice}</span>
                        {activeField === 'price' && (
                          <span className="inline-block w-0.5 h-4 bg-blue-600 ml-0.5 animate-pulse" />
                        )}
                      </span>
                    )
                  ) : (
                    <span className="text-slate-400 font-semibold text-xs">0</span>
                  )}
                </button>
              </div>

              <div>
                <div className="text-[10px] font-extrabold uppercase text-slate-700 mb-0.5 flex items-center justify-between">
                  <span>3. Disc%</span>
                  {activeField === 'disc' && <span className="text-blue-600">●</span>}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    searchInputRef.current?.blur();
                    setActiveField('disc');
                    setReplaceNext(true);
                  }}
                  className={`w-full h-11 px-2 rounded-xl bg-white font-bold text-sm flex items-center justify-center touch-manipulation transition ${
                    activeField === 'disc'
                      ? 'border-2 border-blue-600 ring-2 ring-blue-500/20 text-slate-900'
                      : 'border border-slate-300 text-slate-800'
                  }`}
                >
                  {draftDisc ? (
                    activeField === 'disc' && replaceOnNextKey ? (
                      <span className="bg-blue-600 text-white px-1.5 py-0.5 rounded-md leading-none">
                        {draftDisc}
                      </span>
                    ) : (
                      <span className="inline-flex items-center">
                        <span>{draftDisc}</span>
                        {activeField === 'disc' && (
                          <span className="inline-block w-0.5 h-4 bg-blue-600 ml-0.5 animate-pulse" />
                        )}
                      </span>
                    )
                  ) : (
                    <span className="text-slate-400 font-semibold text-xs">0</span>
                  )}
                </button>
              </div>
            </div>

            {activeField === 'price' && replaceOnNextKey && (
              <div className="text-[10px] font-bold text-blue-700 text-center -mt-1">
                Price selected — type new price directly or press green ENTER
              </div>
            )}
          </div>
        )}
      </div>

      {/* COMPACT FAST BILL ITEMS LIST */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between gap-2 text-xs flex-wrap">
          <div className="flex items-center gap-2">
            <span className="font-extrabold text-slate-700">Bill Items ({cart.length})</span>
            {cart.length > 0 && (
              <span className="text-[11px] font-bold text-slate-500">
                Qty: {cart.reduce((s, r) => s + Number(r.quantity || 0), 0)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {/* Compact Price+GST vs Price (Excl GST) Mode Switch */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => switchPriceInputMode('incl')}
                className={`px-2 py-0.5 rounded-md text-[10px] font-black transition ${
                  priceInputMode === 'incl' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600'
                }`}
              >
                Price+GST
              </button>
              <button
                type="button"
                onClick={() => switchPriceInputMode('excl')}
                className={`px-2 py-0.5 rounded-md text-[10px] font-black transition ${
                  priceInputMode === 'excl' ? 'bg-amber-500 text-white shadow-2xs' : 'text-slate-600'
                }`}
              >
                Price
              </button>
            </div>
            {cart.length > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[10px] font-bold text-slate-400 mr-0.5">All:</span>
                {(['1', '2', '3', 'L'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => applyTierToAllCart(t)}
                    className="px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-blue-600 hover:text-white text-slate-700 text-[10px] font-black transition"
                  >
                    {t === 'L' ? 'L' : `P${t}`}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {cart.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            Search an item above → type Qty → press Enter to bill super fast!
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {cart.map((row, idx) => {
              const effectiveAvail = row.available + (editingDoc ? Number(row.original_qty || 0) : 0);
              const outOfStock = docMode === 'sales' && !overStockUnlocked && row.quantity > effectiveAvail;
              const lineNo = cart.length - idx;
              const isEditingQty = editingCell?.uid === row.uid && editingCell.field === 'qty';
              const isEditingPrice = editingCell?.uid === row.uid && editingCell.field === 'price';
              const isEditingDisc = editingCell?.uid === row.uid && editingCell.field === 'disc';
              const displayPriceNum = priceInputMode === 'excl' ? Number(row.price.toFixed(2)) : Number(row.price_gst.toFixed(2));
              return (
                <div
                  key={row.uid}
                  className={`px-3 py-2.5 space-y-1.5 ${outOfStock ? 'bg-rose-50/50' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-extrabold text-slate-900 leading-snug truncate">
                        <span className="text-slate-400 mr-1">#{lineNo}</span>
                        {row.item_name}
                      </div>
                      <div className="text-[10px] text-slate-500 flex items-center gap-2 flex-wrap">
                        <span>{row.item_code}</span>
                        <span className={outOfStock ? 'text-rose-600 font-bold' : ''}>Stk: {row.available}</span>
                        <span>GST {row.gst_percent}%</span>
                        {priceInputMode === 'excl' ? (
                          <span className="text-blue-600 font-bold">+GST: {formatINR(row.price_gst)}</span>
                        ) : (
                          <span>Base: {formatINR(row.price)}</span>
                        )}
                        {row.discount_percent > 0 && <span className="text-emerald-600 font-bold">-{row.discount_percent}%</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs font-black text-slate-900">{formatINR(row.quantity * row.price_gst)}</span>
                      {(docMode === 'sales' || docMode === 'sales_pack' || docMode === 'quotation') && (
                        <button
                          type="button"
                          onClick={() => {
                            const st = stockItems.find((s) => s.item_code === row.item_code);
                            setQuickPoTarget({
                              item_code: row.item_code,
                              item_name: row.item_name,
                              available: Number(row.available || 0),
                              landing: Number(row.landing || st?.landing || st?.purchase_price_gst || st?.purchase_price || 0),
                              minimum_qty: Number(st?.minimum_qty || 0),
                              maximum_qty: Number(st?.maximum_qty || 0),
                              billQty: Number(row.quantity || 0),
                            });
                            setQuickPoQty('');
                            setQuickPoRemark('');
                          }}
                          title="Auto Reorder Purchase Order"
                          aria-label="Auto Reorder Purchase Order"
                          className="w-6 h-6 rounded-md border border-amber-500/70 bg-amber-950 text-amber-300 hover:bg-amber-500 hover:text-slate-950 text-[9px] font-black flex items-center justify-center shrink-0 transition"
                        >
                          PO
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => removeCartItem(row.uid)}
                        className="p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Remove item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {outOfStock && (
                    <div className="text-[10px] text-rose-600 font-bold flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      Exceeds stock ({row.available})
                    </div>
                  )}

                  {/* Clean direct numeric inputs (auto-select on tap!) + P1/P2/P3/L switcher */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg shrink-0">
                      {(['1', '2', '3', 'L'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => {
                            setEditingCell(null);
                            updateCartItem(row.uid, { priceType: t });
                          }}
                          className={`px-2 py-1 rounded-md text-[10px] font-black transition ${
                            row.priceType === t
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {t === 'L' ? 'L' : `P${t}`}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 flex-1 min-w-[180px]">
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] font-bold text-slate-400">Qty</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={isEditingQty ? editingCell.raw : row.quantity ? String(row.quantity) : ''}
                          onFocus={(e) => {
                            const raw = row.quantity ? String(row.quantity) : '';
                            setEditingCell({ uid: row.uid, field: 'qty', raw });
                            const el = e.currentTarget;
                            el.select();
                            setTimeout(() => el.select(), 0);
                          }}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/[^0-9.]/g, '');
                            setEditingCell({ uid: row.uid, field: 'qty', raw: cleaned });
                            updateCartItem(row.uid, { quantity: Number(cleaned) || 0 });
                          }}
                          onBlur={() => setEditingCell((c) => (c?.uid === row.uid && c.field === 'qty' ? null : c))}
                          className="w-full h-8 px-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-extrabold text-center focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <span
                          className={`text-[9px] font-black shrink-0 ${
                            priceInputMode === 'excl' ? 'text-amber-600' : 'text-slate-400'
                          }`}
                        >
                          {priceInputMode === 'excl' ? 'Excl' : '₹+G'}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={isEditingPrice ? editingCell.raw : displayPriceNum ? String(displayPriceNum) : ''}
                          onFocus={(e) => {
                            const raw = displayPriceNum ? String(displayPriceNum) : '';
                            setEditingCell({ uid: row.uid, field: 'price', raw });
                            const el = e.currentTarget;
                            el.select();
                            setTimeout(() => el.select(), 0);
                          }}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/[^0-9.]/g, '');
                            setEditingCell({ uid: row.uid, field: 'price', raw: cleaned });
                            const val = Number(cleaned) || 0;
                            if (priceInputMode === 'excl') {
                              updateCartItem(row.uid, { price: val });
                            } else {
                              updateCartItem(row.uid, { price_gst: val });
                            }
                          }}
                          onBlur={() => setEditingCell((c) => (c?.uid === row.uid && c.field === 'price' ? null : c))}
                          className={`w-full h-8 px-1.5 rounded-lg text-xs font-extrabold text-right focus:outline-none ${
                            priceInputMode === 'excl'
                              ? 'bg-amber-50/70 border border-amber-300 focus:border-amber-500'
                              : 'bg-slate-50 border border-slate-200 focus:border-blue-500'
                          }`}
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] font-bold text-slate-400">%</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={isEditingDisc ? editingCell.raw : row.discount_percent ? String(row.discount_percent) : ''}
                          placeholder="0"
                          onFocus={(e) => {
                            const raw = row.discount_percent ? String(row.discount_percent) : '';
                            setEditingCell({ uid: row.uid, field: 'disc', raw });
                            const el = e.currentTarget;
                            el.select();
                            setTimeout(() => el.select(), 0);
                          }}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/[^0-9.]/g, '');
                            setEditingCell({ uid: row.uid, field: 'disc', raw: cleaned });
                            updateCartItem(row.uid, { discount_percent: Math.min(100, Math.max(0, Number(cleaned) || 0)) });
                          }}
                          onBlur={() => setEditingCell((c) => (c?.uid === row.uid && c.field === 'disc' ? null : c))}
                          className="w-full h-8 px-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-bold text-center focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Payment & Save Footer Card */}
      <div className="bg-slate-950 text-white rounded-3xl p-4 shadow-xl space-y-3">
        {docMode !== 'quotation' && (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1.5">
              {(['CASH', 'CREDIT', 'ADVANCE CREDIT'] as const).map((pt) => {
                const disabled =
                  (docMode === 'sales_order' && pt !== 'CREDIT') ||
                  (pt === 'ADVANCE CREDIT' && !convertingOrderId);
                return (
                  <button
                    key={pt}
                    type="button"
                    disabled={disabled}
                    onClick={() => setPaymentType(pt)}
                    className={`py-1.5 rounded-xl text-[11px] font-extrabold transition ${
                      paymentType === pt
                        ? 'bg-sky-400 text-slate-950'
                        : 'bg-white/10 text-slate-300 hover:bg-white/15'
                    } disabled:opacity-30`}
                  >
                    {pt}
                  </button>
                );
              })}
            </div>

            {(paymentType !== 'CASH' || docMode === 'sales_order') && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">
                    {docMode === 'sales_order' ? 'Advance Paid (₹)' : 'Paid Now (₹)'}
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={paidAmountInput}
                    onChange={(e) => setPaidAmountInput(e.target.value)}
                    placeholder="0.00"
                    className="w-full h-9 px-3 rounded-xl bg-white/10 border border-white/15 text-white font-extrabold text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Balance Due</label>
                  <div className="h-9 px-3 rounded-xl bg-white/5 border border-white/10 flex items-center font-extrabold text-sm text-amber-300">
                    {formatINR(balanceAmount)}
                  </div>
                </div>
              </div>
            )}

            {convertingOrderId && salesOrderAdvance > 0 && (
              <div className="text-xs text-sky-300 font-semibold">
                Sales Order Advance Applied: {formatINR(salesOrderAdvance)}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-white/10">
          <div>
            <div className="text-[11px] text-slate-400 font-semibold">
              Grand Total {Math.abs(roundOff) > 0.001 ? `(RO ${roundOff > 0 ? '+' : ''}${roundOff.toFixed(2)})` : ''}
            </div>
            <div className="text-2xl font-black text-white">{formatINR(roundedTotal)}</div>
          </div>
          <button
            type="button"
            disabled={saving || !cart.length}
            onClick={handleSave}
            className="px-5 h-12 rounded-2xl bg-gradient-to-r from-emerald-400 to-teal-400 hover:brightness-105 active:scale-95 text-slate-950 font-black text-sm flex items-center gap-2 shadow-lg disabled:opacity-50 transition"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4.5 h-4.5" />}
            {saving ? 'Saving...' : editingDoc ? 'Update & Print' : 'Save & Print'}
          </button>
        </div>
      </div>

      {/* MEMOIZED ZERO-LATENCY PORTALED POS KEYBOARD DOCK */}
      {anyBuiltInDockOpen && (
        <POSKeyboardDock
          mode={activeCustomerField === 'mobile' || (!activeCustomerField && Boolean(draftItem)) ? 'numpad' : 'search'}
          bottomNavHeight={bottomNavHeight}
          goEnabled={activeCustomerField ? true : filteredStock.length > 0}
          enterLabel={
            activeCustomerField === 'mobile'
              ? matchedOldCustomer
                ? '✓ DONE'
                : '→ NAME'
              : activeField === 'qty'
              ? '→ PRICE'
              : activeField === 'price' && stopAtDiscount
              ? '→ DISC'
              : '✓ ADD'
          }
          actionsRef={kbActionsRef}
        />
      )}

      {/* Quick Auto Reorder Purchase Order Modal (matches desktop newsoq.html) */}
      {quickPoTarget && (
        <div className="fixed inset-0 z-[95] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 text-slate-100 w-full max-w-sm rounded-2xl border border-amber-500/50 shadow-2xl p-5 space-y-4 animate-in">
            <div>
              <h3 className="text-base font-black text-amber-400">Auto Reorder (Purchase Order)</h3>
              <p className="text-xs text-slate-300 mt-0.5">
                {quickPoTarget.item_name} {quickPoTarget.item_code ? `(${quickPoTarget.item_code})` : ''}
              </p>
            </div>

            <div className="grid grid-cols-5 items-center text-center bg-slate-950/80 rounded-xl p-3 text-xs">
              <div>
                <div className="text-[10px] text-slate-400 uppercase font-bold">Stock</div>
                <div className="text-base font-black text-white mt-0.5">{quickPoTarget.available}</div>
              </div>
              <div className="text-slate-500 font-black">+</div>
              <div>
                <div className="text-[10px] text-amber-400 uppercase font-bold">Order</div>
                <div className="text-base font-black text-amber-400 mt-0.5">{Number(quickPoQty || 0)}</div>
              </div>
              <div className="text-slate-500 font-black">=</div>
              <div>
                <div className="text-[10px] text-emerald-400 uppercase font-bold">Total</div>
                <div className="text-base font-black text-emerald-400 mt-0.5">
                  {quickPoTarget.available + (Number(quickPoQty || 0) || 0)}
                </div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Reorder Quantity *</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="any"
                  autoFocus
                  value={quickPoQty}
                  onChange={(e) => setQuickPoQty(e.target.value)}
                  placeholder="Enter PO quantity (e.g. 10)"
                  className="w-full h-11 px-3 rounded-xl bg-slate-800 border border-slate-700 text-white font-black text-base focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Remark (Optional)</label>
                <input
                  type="text"
                  value={quickPoRemark}
                  onChange={(e) => setQuickPoRemark(e.target.value)}
                  placeholder="Urgent / supplier note..."
                  className="w-full h-10 px-3 rounded-xl bg-slate-800 border border-slate-700 text-white text-xs focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={savingQuickPo}
                onClick={() => setQuickPoTarget(null)}
                className="h-10 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingQuickPo}
                onClick={async () => {
                  const qtyNum = Number(quickPoQty || 0);
                  if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
                    toast('Enter a reorder quantity greater than 0.', 'error');
                    return;
                  }
                  setSavingQuickPo(true);
                  try {
                    // Check for existing pending PO for the same item_code
                    const { data: pendingItems } = await sb
                      .from('purchase_order_item_details')
                      .select('purchase_order_id, quantity, received_qty, status')
                      .eq('item_code', quickPoTarget.item_code)
                      .eq('status', 'PENDING');

                    if (pendingItems && pendingItems.length > 0) {
                      const poIds = Array.from(new Set(pendingItems.map((p: Record<string, unknown>) => p.purchase_order_id).filter(Boolean)));
                      if (poIds.length) {
                        const { data: pendingHeaders } = await sb
                          .from('purchase_order_details')
                          .select('id, po_number, status')
                          .in('id', poIds)
                          .eq('status', 'PENDING')
                          .limit(1);
                        if (pendingHeaders && pendingHeaders.length > 0) {
                          const existingNo = pendingHeaders[0].po_number || pendingHeaders[0].id;
                          toast(`${existingNo} already has this item pending.`, 'info');
                          setQuickPoTarget(null);
                          return;
                        }
                      }
                    }

                    let poNumber = '';
                    try {
                      const { data: poData, error: poErr } = await sb.rpc('generate_po_number');
                      if (!poErr && poData) poNumber = String(poData);
                    } catch {
                      // fallback below
                    }
                    if (!poNumber) {
                      const d = new Date();
                      poNumber = `AUTO-PO-${d.toISOString().slice(0, 10).replace(/-/g, '')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
                    }

                    const modeLbl = docMode === 'sales_pack' ? 'BILL' : docMode === 'quotation' ? 'QUOTATION' : 'SALES';
                    const headerBase: Record<string, unknown> = {
                      po_number: poNumber,
                      order_date: todayISO(),
                      supplier_name: 'AUTO REORDER',
                      supplier_gst: '',
                      supplier_mobile: '',
                      supplier_address: '',
                      remark: `AUTO PO FROM MOBILE ${modeLbl} - MANUAL REORDER`,
                      status: 'PENDING',
                      created_by: profile?.email || profile?.full_name || '',
                    };
                    let headerRes = await sb.from('purchase_order_details').insert([headerBase]).select().single();
                    if (headerRes.error && String(headerRes.error.message || '').includes('supplier_mobile')) {
                      const { supplier_mobile: _omit, ...withoutMob } = headerBase;
                      headerRes = await sb.from('purchase_order_details').insert([withoutMob]).select().single();
                    }
                    if (headerRes.error) throw headerRes.error;

                    const remainingAfter = Math.max(0, quickPoTarget.available - quickPoTarget.billQty);
                    const { error: itemErr } = await sb.from('purchase_order_item_details').insert([
                      {
                        purchase_order_id: headerRes.data.id,
                        item_code: quickPoTarget.item_code,
                        item_name: quickPoTarget.item_name,
                        is_new_item: false,
                        quantity: qtyNum,
                        received_qty: 0,
                        price: quickPoTarget.landing || 0,
                        remark: quickPoRemark.trim() || `AUTO REORDER: MAX ${quickPoTarget.maximum_qty} - REMAINING ${remainingAfter}`,
                        status: 'PENDING',
                      },
                    ]);
                    if (itemErr) throw itemErr;

                    toast(`Auto Reorder ${poNumber} created!`, 'success');
                    setQuickPoTarget(null);
                  } catch (err) {
                    toast(err instanceof Error ? err.message : 'Failed to create Purchase Order', 'error');
                  } finally {
                    setSavingQuickPo(false);
                  }
                }}
                className="h-10 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs disabled:opacity-60"
              >
                {savingQuickPo ? 'Saving...' : 'Save Auto Reorder'}
              </button>
            </div>
          </div>
        </div>
      )}

      <BillPrintModal doc={printDoc} onClose={() => setPrintDoc(null)} />
    </div>
  );
};
