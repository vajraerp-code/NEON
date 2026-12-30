export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: string;
  approved: boolean;
}

export type AppRoute =
  | 'dashboard'
  | 'billing'
  | 'returns'
  | 'cash'
  | 'ai'
  | 'credit'
  | 'crm'
  | 'studio'
  | 'reports'
  | 'purchase'
  | 'stock'
  | 'gst'
  | 'damage'
  | 'digital_file'
  | 'website_orders'
  | 'more';

export type DocMode = 'sales' | 'quotation' | 'sales_order' | 'sales_pack';

export interface StockBalanceRow {
  item_code: string;
  item_name: string;
  barcode?: string | null;
  price1?: number | null;
  price1_gst?: number | null;
  price2?: number | null;
  price2_gst?: number | null;
  price3?: number | null;
  price3_gst?: number | null;
  landing?: number | null;
  purchase_price?: number | null;
  purchase_price_gst?: number | null;
  gst_percent?: number | null;
  hsn_code?: string | null;
  department?: string | null;
  minimum_qty?: number | null;
  maximum_qty?: number | null;
  balance?: number | null;
}

export interface StockItemFull extends StockBalanceRow {
  id?: number;
  brand?: string | null;
  category?: string | null;
  model_no?: string | null;
  quantity?: number | null;
  product_image_url?: string | null;
  product_image_alt?: string | null;
  product_image_updated_at?: string | null;
}

export interface CustomerRow {
  customer_id?: number;
  name: string;
  mobile: string;
  address?: string | null;
  gst_number?: string | null;
  state_code?: string | null;
  customer_remark?: string | null;
}

export interface BillCartItem {
  uid: string;
  item_code: string;
  item_name: string;
  hsn_code: string;
  gst_percent: number;
  quantity: number;
  priceType: '1' | '2' | '3' | 'L';
  price: number; // base ex-GST
  discount_percent: number;
  price_gst: number; // net incl-GST after discount
  landing: number;
  available: number;
  department: string;
  original_qty?: number;
  price1?: number;
  price1_gst?: number;
  price2?: number;
  price2_gst?: number;
  price3?: number;
  price3_gst?: number;
  purchase_price_gst?: number;
}

export interface CashTransactionRow {
  id: number;
  voucher_no: string;
  txn_date: string;
  txn_type: 'payment' | 'receipt';
  party_id?: number | null;
  party_name: string;
  customer_mobile?: string | null;
  amount: number;
  remarks?: string | null;
  approval_status: 'pending' | 'approved' | 'rejected';
  approved_by?: string | null;
  approved_at?: string | null;
  approval_note?: string | null;
  reference_id?: number | null;
  reference_type?: string | null;
  is_checked?: boolean;
  created_at?: string;
}

export interface SalesReturnRow {
  id: number;
  return_number?: number | null;
  return_date: string;
  original_sales_id?: number | null;
  customer_name?: string | null;
  customer_mobile?: string | null;
  gst_number?: string | null;
  total_return_amount: number;
  return_payment_type?: string | null;
  settlement_mode?: string | null;
  cash_refund_amount?: number | null;
  credit_adjustment_amount?: number | null;
  approval_status?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  is_accepted?: boolean | null;
  accepted_at?: string | null;
  accepted_by?: string | null;
  created_at?: string;
}

export interface CreditEntry {
  date: string;
  type: 'bill' | 'payment' | 'receipt' | 'advance' | 'return';
  ref: string;
  label: string;
  debit: number;
  credit: number;
  amount: number;
  id?: number;
  runningBalance?: number;
}

export interface CreditAccount {
  key: string;
  name: string;
  mobile: string;
  address: string;
  bills: number;
  billAmount: number;
  payments: number;
  receipts: number;
  advances: number;
  returns: number;
  openingBalance: number;
  balance: number;
  lastDate: string;
  entries: CreditEntry[];
}

export interface CRMMeta {
  entry_type: 'LEAD' | 'ENQUIRY' | 'COMPLAINT' | 'SERVICE' | 'FOLLOW-UP' | 'REPLACEMENT';
  complaint_status: 'OPEN' | 'IN PROGRESS' | 'SOLVED' | 'CLOSED';
  complaint_title: string;
  complaint_open_date: string;
  complaint_solved_date: string;
  solution_notes: string;
  assigned_to: string;
  last_contact_date: string;
}

export interface CRMRow {
  id: number;
  name: string;
  mobile: string;
  salesman?: string | null;
  address?: string | null;
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | string | null;
  next_followup_date?: string | null;
  notes?: string | null;
  created_at?: string;
}

export interface BillingConversionIntent {
  kind: 'quotation' | 'sales_order' | 'website_enquiry';
  id: number;
}

export interface BillingEditIntent {
  mode: DocMode;
  id: number;
}
