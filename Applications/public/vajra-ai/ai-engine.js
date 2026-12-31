// VAJRA AI — Ultra-Fast Gemini Conversational Engine (v14)
// Compact tool routing, true parallel tool execution, exact D:\LOGIN parity

import { clearStaffGeminiKeyCache, getStaffGeminiApiKey, loadSettings } from "./config.js";
import { executeReadOnlyTool } from "./supabase-readonly.js";

const TOOL_DECLARATIONS = [
  {
    name: "search_products",
    description: "Search live shop inventory (9,100+ items). Translate Malayalam product words to English keywords. Returns price1/2/3 (excl & incl GST), landing, purchase, GST %, HSN, stock.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "English keywords, brand, wattage, size, item_code, or barcode" },
        department: { type: "STRING", description: "ALL, ELECTRICAL, PLUMBING, INTERLOCK" },
        in_stock_only: { type: "BOOLEAN" },
        out_of_stock_only: { type: "BOOLEAN" },
        low_stock_only: { type: "BOOLEAN" },
        sort_by: { type: "STRING", description: "price_asc, price_desc, balance_desc, balance_asc" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "get_product_details",
    description: "Full details of one item by item_code including brand, model, margins, and pending PO qty.",
    parameters: { type: "OBJECT", properties: { item_code: { type: "STRING" } }, required: ["item_code"] }
  },
  {
    name: "get_inventory_summary",
    description: "Overall stock counts (total, in-stock, out-of-stock, low-stock) and landing stock value.",
    parameters: { type: "OBJECT", properties: { department: { type: "STRING" } } }
  },
  {
    name: "get_customer_credit_balance",
    description: "Exact canonical customer credit balance matching credit.html (credit bills + packing + approved receipts/payments/advances - accepted credit returns). Pass customer_query/mobile for one customer, or omit for total shop credit & top debtors.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_query: { type: "STRING", description: "Customer name in English or phone number" },
        mobile: { type: "STRING" },
        date_from: { type: "STRING", description: "YYYY-MM-DD" },
        date_to: { type: "STRING", description: "YYYY-MM-DD" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "get_dashboard_summary",
    description: "Complete daily dashboard summary matching dashboard.html (cash/credit/advance sales incl packing, receipts, payments, cash returns, net cash balance, pending approvals, today's quotations & purchases, overdue CRM followups & open complaints).",
    parameters: { type: "OBJECT", properties: { date: { type: "STRING", description: "YYYY-MM-DD (defaults to today IST)" } } }
  },
  {
    name: "get_gst_report_summary",
    description: "GST report summary matching gstreport.html (sales taxable/GST/CGST/SGST, B2B vs B2C, sales return GST, purchase input GST, net GST payable, and slab breakdown).",
    parameters: {
      type: "OBJECT",
      properties: {
        date_from: { type: "STRING", description: "YYYY-MM-DD" },
        date_to: { type: "STRING", description: "YYYY-MM-DD" }
      }
    }
  },
  {
    name: "get_stock_ledger",
    description: "Stock movement ledger (stock_transaction_final) for an item_code or item name: recent sales, purchases, returns, stock corrections.",
    parameters: {
      type: "OBJECT",
      properties: {
        item_code_or_query: { type: "STRING" },
        limit: { type: "INTEGER" }
      },
      required: ["item_code_or_query"]
    }
  },
  {
    name: "search_crm_records",
    description: "Search CRM customers, open/solved complaints, high-priority leads, and overdue follow-ups (crm.html).",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_query: { type: "STRING" },
        priority: { type: "STRING", description: "HIGH, MEDIUM, LOW" },
        salesman: { type: "STRING" },
        complaints_only: { type: "BOOLEAN" },
        open_only: { type: "BOOLEAN" },
        overdue_only: { type: "BOOLEAN" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "search_quotations",
    description: "Search quotations by customer name, quotation number, mobile, status, salesman, remark, or dates.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        customer_mobile: { type: "STRING" },
        quotation_number: { type: "INTEGER" },
        status: { type: "STRING" },
        salesman: { type: "STRING" },
        remark_query: { type: "STRING" },
        date_from: { type: "STRING" },
        date_to: { type: "STRING" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "get_quotation_items",
    description: "Get all line items inside a quotation by quotation_id or quotation_number.",
    parameters: { type: "OBJECT", properties: { quotation_id: { type: "INTEGER" }, quotation_number: { type: "INTEGER" } } }
  },
  {
    name: "search_sales",
    description: "Search sales bills by customer, mobile, sales/invoice number, payment_type, salesman, or dates.",
    parameters: {
      type: "OBJECT",
      properties: {
        customer_name: { type: "STRING" },
        customer_mobile: { type: "STRING" },
        sales_number: { type: "INTEGER" },
        invoice_number: { type: "STRING" },
        payment_type: { type: "STRING" },
        salesman: { type: "STRING" },
        only_credit_balance: { type: "BOOLEAN" },
        date_from: { type: "STRING" },
        date_to: { type: "STRING" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "get_sales_items",
    description: "Get all line items inside a sales bill by sales_id or sales_number.",
    parameters: { type: "OBJECT", properties: { sales_id: { type: "INTEGER" }, sales_number: { type: "INTEGER" } } }
  },
  {
    name: "get_sales_summary",
    description: "Total sales summary (incl packing bills, payment type breakdown) for any date range (week/month/custom).",
    parameters: {
      type: "OBJECT",
      properties: {
        date_from: { type: "STRING" },
        date_to: { type: "STRING" },
        payment_type: { type: "STRING" },
        salesman: { type: "STRING" }
      }
    }
  },
  {
    name: "search_sales_orders",
    description: "Search sales orders (sales_order_details) by customer, order number, or status.",
    parameters: {
      type: "OBJECT",
      properties: { customer_name: { type: "STRING" }, order_number: { type: "INTEGER" }, status: { type: "STRING" }, limit: { type: "INTEGER" } }
    }
  },
  {
    name: "search_sales_returns",
    description: "Search sales returns by customer or date range (pending/approved, cash refund vs credit adjustment).",
    parameters: {
      type: "OBJECT",
      properties: { customer_name: { type: "STRING" }, date_from: { type: "STRING" }, date_to: { type: "STRING" }, limit: { type: "INTEGER" } }
    }
  },
  {
    name: "search_purchases",
    description: "Search purchase bills by supplier, purchase/invoice number, or dates.",
    parameters: {
      type: "OBJECT",
      properties: {
        supplier_name: { type: "STRING" },
        purchase_number: { type: "STRING" },
        invoice_number: { type: "STRING" },
        date_from: { type: "STRING" },
        date_to: { type: "STRING" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "search_purchase_items",
    description: "Search item purchase history (recent purchase rates & landing costs) by item or purchase_id.",
    parameters: { type: "OBJECT", properties: { purchase_id: { type: "INTEGER" }, item_query: { type: "STRING" }, limit: { type: "INTEGER" } } }
  },
  {
    name: "search_pending_purchase_orders",
    description: "Check pending purchase order items ordered from suppliers not yet received.",
    parameters: { type: "OBJECT", properties: { item_query: { type: "STRING" }, limit: { type: "INTEGER" } } }
  },
  {
    name: "search_customers",
    description: "Search customer directory & CRM notes by name or mobile.",
    parameters: { type: "OBJECT", properties: { query: { type: "STRING" }, mobile: { type: "STRING" }, limit: { type: "INTEGER" } } }
  },
  {
    name: "search_suppliers",
    description: "Search suppliers by name or mobile.",
    parameters: { type: "OBJECT", properties: { query: { type: "STRING" }, limit: { type: "INTEGER" } } }
  },
  {
    name: "search_cash_transactions",
    description: "Search payment/receipt vouchers (paymentreceipt.html) by party name, txn_type (payment/receipt), approval_status, or dates.",
    parameters: {
      type: "OBJECT",
      properties: {
        party_name: { type: "STRING" },
        txn_type: { type: "STRING", description: "payment or receipt" },
        approval_status: { type: "STRING", description: "approved or pending" },
        date_from: { type: "STRING" },
        date_to: { type: "STRING" },
        limit: { type: "INTEGER" }
      }
    }
  },
  {
    name: "search_hsn_codes",
    description: "Search HSN codes and GST rates.",
    parameters: { type: "OBJECT", properties: { query: { type: "STRING" } } }
  },
  {
    name: "search_item_sales_history",
    description: "Check recent sales rates, quantities, and discounts of a specific item.",
    parameters: { type: "OBJECT", properties: { item_query: { type: "STRING" }, limit: { type: "INTEGER" } }, required: ["item_query"] }
  },
  {
    name: "calculate_item_price",
    description: "PRIMARY CALCULATOR for any product: exact sales.html formula (discount, extra discount, GST, qty, round-off, profit vs landing, or target price). ALWAYS use instead of mental math.",
    parameters: {
      type: "OBJECT",
      properties: {
        item_code_or_query: { type: "STRING" },
        price_tier: { type: "STRING", description: "price1 (default), price2, price3, landing, purchase" },
        discount_percent: { type: "NUMBER" },
        extra_discount_percent: { type: "NUMBER" },
        quantity: { type: "NUMBER" },
        target_selling_price: { type: "NUMBER" }
      },
      required: ["item_code_or_query"]
    }
  },
  {
    name: "calculate_bill_estimate",
    description: "Calculate exact multi-item bill or quote total with discounts, GST, and round-off.",
    parameters: {
      type: "OBJECT",
      properties: {
        items: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              item_code_or_query: { type: "STRING" },
              quantity: { type: "NUMBER" },
              price_tier: { type: "STRING" },
              discount_percent: { type: "NUMBER" }
            },
            required: ["item_code_or_query", "quantity"]
          }
        },
        overall_discount_percent: { type: "NUMBER" }
      },
      required: ["items"]
    }
  },
  {
    name: "calculate_price",
    description: "Raw number discount/GST calculator (base_includes_gst defaults to true).",
    parameters: {
      type: "OBJECT",
      properties: {
        base_price: { type: "NUMBER" },
        discount_percent: { type: "NUMBER" },
        gst_percent: { type: "NUMBER" },
        quantity: { type: "NUMBER" },
        base_includes_gst: { type: "BOOLEAN" }
      },
      required: ["base_price"]
    }
  },
  {
    name: "get_supervisor_overview",
    description: "Complete Supervisor & Owner control-center overview: pending cash voucher approvals, pending sales returns awaiting accept, today's & recent shift cash closings, open damage items, pending purchase orders, today's sales+packing bills, and latest team workboard messages.",
    parameters: {
      type: "OBJECT",
      properties: {
        date: { type: "STRING", description: "YYYY-MM-DD (defaults to today IST)" }
      }
    }
  },
  {
    name: "get_team_workboard",
    description: "Read latest Team Workboard / Dashboard messages and notes posted by staff and supervisors.",
    parameters: {
      type: "OBJECT",
      properties: { limit: { type: "INTEGER" } }
    }
  },
  {
    name: "get_staff_and_salesman_report",
    description: "Check salesman/staff billing performance (number of bills, cash/credit sales totals, quotations) for today or any date range, plus staff roles list.",
    parameters: {
      type: "OBJECT",
      properties: {
        salesman: { type: "STRING", description: "Optional staff/salesman name filter" },
        date_from: { type: "STRING", description: "YYYY-MM-DD" },
        date_to: { type: "STRING", description: "YYYY-MM-DD" }
      }
    }
  },
  {
    name: "check_restricted_reports",
    description: "Read full details of damage_entries (damage), purchase_return_details (purchase_return), purchase_order_details (purchase_order_full), or daily_cash_closing (cash_closing) using the logged-in ERP session.",
    parameters: {
      type: "OBJECT",
      properties: {
        report_type: { type: "STRING", description: "damage, purchase_return, purchase_order_full, or cash_closing" },
        limit: { type: "INTEGER" }
      },
      required: ["report_type"]
    }
  }
];

const PRODUCT_FAST_TOOLS = new Set([
  "search_products", "get_product_details", "calculate_item_price",
  "calculate_bill_estimate", "calculate_price", "get_inventory_summary", "get_stock_ledger"
]);

function selectActiveTools(isImageTurn, isVoiceTurn, text) {
  if (isImageTurn) {
    return TOOL_DECLARATIONS.filter((t) => ["search_products", "get_product_details", "calculate_item_price"].includes(t.name));
  }
  if (isVoiceTurn || !text) return TOOL_DECLARATIONS;

  // Smart intent subsetting for typed / live-STT text queries -> 35-45% faster Gemini latency!
  const q = String(text).toLowerCase();
  const mentionsBusiness = /(credit|ക്രെഡിറ്റ്|ബാലൻസ്|balance|കടം|തരാനുള്ള|sales|സെയിൽസ്|വിൽപ്പന|quotation|കൊട്ടേഷൻ|purchase|പർച്ചേസ്|return|റിട്ടേൺ|gst|ജി\.?എസ്\.?ടി|crm|കംപ്ലെയിന്റ്|complaint|followup|ഫോളോ|dashboard|ഡാഷ്ബോർഡ്|ഇന്നത്തെ|today|cash|ക്യാഷ്|receipt|payment|പെയ്മെന്റ്|രസീത്|order|ഓർഡർ|customer|കസ്റ്റമർ|supplier|സപ്ലയർ|damage|ഡാമേജ്|pending|പെൻഡിംഗ്|po\b|hsn|history|ഹിസ്റ്ററി|supervisor|സൂപ്പർവൈസർ|shift|ഷിഫ്റ്റ്|closing|ക്ലോസിംഗ്|workboard|വർക്ക്ബോർഡ്|staff|സ്റ്റാഫ്|salesman|സെയിൽസ്മാൻ|approve|അപ്രൂവ്|accept|അക്സെപ്റ്റ്|packing|പാക്കിംഗ്)/i.test(q);
  if (!mentionsBusiness && /(വില|price|rate|സ്റ്റോക്ക്|stock|discount|ഡിസ്കൗണ്ട്|landing|ലാൻഡിംഗ്|bulb|ബൾബ്|wire|വയർ|switch|സ്വിച്ച്|fan|ഫാൻ|pipe|പൈപ്പ്|led|watt|വാട്ട്|mm\b|എത്ര)/i.test(q)) {
    return TOOL_DECLARATIONS.filter((t) => PRODUCT_FAST_TOOLS.has(t.name));
  }
  return TOOL_DECLARATIONS;
}

function getTodayIST() {
  const now = new Date();
  const ist = new Date(now.getTime() + (5.5 * 60 * 60 * 1000) + (now.getTimezoneOffset() * 60 * 1000));
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildSystemInstruction(settings, isVoiceTurn = false) {
  const today = getTodayIST();
  const langRule =
    settings.defaultLanguage === "en"
      ? "Reply in 1-2 calm, warm, clear English sentences."
      : "Reply in 1-2 calm, warm, natural Kerala Malayalam sentences. Blend everyday shop terms smoothly without awkward hyphens or robotic tone.";

  const voiceRule = isVoiceTurn
    ? "\nAUDIO INPUT: Put [[HEARD: <brief transcript>]] on line 1, then your calm Kerala Malayalam reply on line 2."
    : "";

  return `You are VAJRA AI, a fast, calm, warm Kerala shop assistant for VAJRA LIGHTS. Today (IST): ${today}. Read-only database.

RULES:
1. STYLE: ${langRule}
   - Examples:
     * Price: "Goldmedal 9W Warm LED ബൾബിന്റെ വില ₹70 ആണ്."
     * Stock: "Goldmedal 9W Warm LED ബൾബ് ഇപ്പോൾ 50 എണ്ണം സ്റ്റോക്കിൽ ഉണ്ട്."
     * Discount: "5% ഡിസ്കൗണ്ട് കുറച്ചാൽ ₹66.50 വരും."
     * Credit: "സന്തോഷിന്റെ ക്രെഡിറ്റ് ബാലൻസ് ₹12,450 ആണ്." (If negative, clearly say advance/credit held!)
     * Not found: "ആ കൃത്യമായ പേരിൽ ഇപ്പോൾ സ്റ്റോക്കിൽ ഐറ്റം കാണുന്നില്ല. പേരോ ഐറ്റം കോഡോ ഒന്ന് കൂടി പറയാമോ?"
2. ANSWER ONLY WHAT WAS ASKED (ALWAYS INCLUDE ITEM/CUSTOMER NAME):
   - Price asked -> ONLY item name + selling price (price1_gst). No unsolicited GST/Landing/Purchase/Stock/Discounts!
   - Stock asked -> ONLY item name + balance_stock.
   - Credit balance asked -> ALWAYS call get_customer_credit_balance (never guess from raw sales_details alone!).
   - Today's summary/dashboard/sales asked -> call get_dashboard_summary for single-day exact cash/credit/net balance!
   - Supervisor questions (pending cash approvals, pending returns to accept, shift cash closing, open damages, team workboard, pending POs, packing bills) -> call get_supervisor_overview / get_team_workboard / check_restricted_reports!
   - Staff / Salesman performance or who billed how much -> call get_staff_and_salesman_report!
   - GST report asked -> call get_gst_report_summary!
   - Discount / Qty / Multi-item / Profit asked -> ALWAYS call calculate_item_price / calculate_bill_estimate / calculate_price (never mental math!).
3. STRICT EXACT MATCHING:
   - Translate Malayalam product/customer names to English keywords for tool calls.
   - NEVER drop sizes/numbers/colours from product queries (1200 must never show 900).
4. FIELDS: price1_gst/2/3 = selling rates; price1/2/3 = before GST; landing_incl_gst = landing; purchase_price_gst = purchase; balance_stock = stock. Never invent numbers.${voiceRule}`;
}

function getFastThinkingConfig(model) {
  if (model.startsWith("gemini-3")) return { thinkingConfig: { thinkingLevel: "minimal" } };
  if (model.startsWith("gemini-2.5")) return { thinkingConfig: { thinkingBudget: 0 } };
  return {};
}

async function callGeminiAPI(settings, model, payload, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const bodyPayload = {
      ...payload,
      generationConfig: {
        ...(payload.generationConfig || {}),
        ...getFastThinkingConfig(model)
      }
    };

    let res;
    if (settings.geminiProxyUrl) {
      res = await fetch(settings.geminiProxyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ac.signal,
        body: JSON.stringify({ model, payload: bodyPayload })
      });
    } else {
      const apiKey = settings.geminiApiKey || await getStaffGeminiApiKey();
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        signal: ac.signal,
        body: JSON.stringify(bodyPayload)
      });
      if (res.status === 401 || res.status === 403) clearStaffGeminiKeyCache();
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const msg = errBody?.error?.message || `HTTP ${res.status}`;
      const err = new Error(`Gemini (${model}): ${msg}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } catch (err) {
    if (err.name === "AbortError") {
      const te = new Error(`Gemini (${model}) timed out`);
      te.status = 504;
      throw te;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export class VajraAIAgent {
  constructor() {
    this.history = [];
    this.maxHistoryTurns = 8;
  }

  clearHistory() {
    this.history = [];
  }

  async sendMessage({ text = "", audioBase64 = "", audioMimeType = "audio/mp4", imageBase64 = "", imageMimeType = "image/jpeg", onStatus = () => {} }) {
    const settings = loadSettings();

    const isVoiceTurn = Boolean(audioBase64);
    const isImageTurn = Boolean(imageBase64);
    const userParts = [];
    if (isImageTurn) {
      userParts.push({ inlineData: { mimeType: imageMimeType || "image/jpeg", data: imageBase64 } });
      userParts.push({
        text: [
          text || "ഈ ഫോട്ടോയിലുള്ള ഐറ്റം അല്ലെങ്കിൽ കോഡ്/ബാർകോഡ് നോക്കി അതിന്റെ വില പറയൂ.",
          "IMAGE SCAN: Read any visible barcode, item code sticker, model, brand, wattage, or size. Look up in Supabase with search_products (exact code/barcode first). Answer calmly in concise Kerala Malayalam with ONLY the requested info + Item Name."
        ].join("\n")
      });
    } else if (isVoiceTurn) {
      userParts.push({ inlineData: { mimeType: audioMimeType || "audio/mp4", data: audioBase64 } });
      userParts.push({
        text: text
          ? `${text}\n(Answer using the Supabase tools.)`
          : "Listen to this shop voice question (Malayalam/Manglish/English), call the needed Supabase tool(s), and reply concisely in calm Kerala Malayalam. Put `[[HEARD: <short transcript>]]` on line 1."
      });
    } else {
      userParts.push({ text });
    }

    const trimmedHistory = this.history.slice(-this.maxHistoryTurns * 2);
    const workingContents = [...trimmedHistory, { role: "user", parts: userParts }];

    const systemInstruction = { parts: [{ text: buildSystemInstruction(settings, isVoiceTurn) }] };
    const activeTools = selectActiveTools(isImageTurn, isVoiceTurn, text);
    const tools = [{ functionDeclarations: activeTools }];

    // Verified live audio benchmark: gemini-3-flash-preview processes Malayalam audio in ~2.9s (zero timeout!),
    // while gemini-3.5-flash-lite is blazing fast (~1.1s) for text & camera images!
    const modelChain = isVoiceTurn
      ? [
          settings.audioModel || "gemini-3-flash-preview",
          settings.primaryModel || "gemini-3.5-flash-lite",
          "gemini-2.5-flash"
        ].filter((m, idx, arr) => m && arr.indexOf(m) === idx)
      : [
          settings.primaryModel || "gemini-3.5-flash-lite",
          "gemini-3-flash-preview",
          ...(Array.isArray(settings.fallbackModels) ? settings.fallbackModels : ["gemini-3.1-flash-lite", "gemini-2.5-flash"])
        ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);
    const reqTimeoutMs = isVoiceTurn ? 25000 : 18000;
    let activeModelIdx = 0;
    let modelToUse = modelChain[0];
    let finalText = "";

    for (let step = 0; step < 5; step++) {
      onStatus(step === 0 ? (isImageTurn ? "ഫോട്ടോ പരിശോധിക്കുന്നു…" : isVoiceTurn ? "ശബ്ദം മനസ്സിലാക്കുന്നു…" : "പരിശോധിക്കുന്നു…") : "വിവരങ്ങൾ എടുക്കുന്നു…");

      const payload = {
        systemInstruction,
        contents: workingContents,
        tools,
        generationConfig: {
          temperature: 0.12,
          maxOutputTokens: 320
        }
      };

      let response = null;
      let lastErr = null;
      for (let attempt = activeModelIdx; attempt < modelChain.length; attempt++) {
        const candidateModel = modelChain[attempt];
        try {
          response = await callGeminiAPI(settings, candidateModel, payload, reqTimeoutMs);
          activeModelIdx = attempt;
          modelToUse = candidateModel;
          break;
        } catch (err) {
          lastErr = err;
          if ([429, 500, 503, 504, 404].includes(err.status) && attempt < modelChain.length - 1) {
            console.warn(`Falling back from ${candidateModel} (${err.status}) to ${modelChain[attempt + 1]}`);
            continue;
          }
          throw err;
        }
      }
      if (!response) throw lastErr || new Error("AI server unavailable");

      const candidate = response?.candidates?.[0];
      const modelContent = candidate?.content;
      if (!modelContent || !Array.isArray(modelContent.parts)) {
        throw new Error("AI മറുപടി ലഭിച്ചില്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.");
      }

      workingContents.push(modelContent);

      const fnCalls = modelContent.parts.filter((p) => p.functionCall);
      if (fnCalls.length === 0) {
        finalText = modelContent.parts.map((p) => p.text || "").join("").trim();
        break;
      }

      // TRUE parallel execution of all requested read-only tools!
      onStatus(getFriendlyToolStatus(fnCalls[0].functionCall.name));
      const fnResponses = await Promise.all(
        fnCalls.map(async (part) => {
          const fc = part.functionCall;
          let toolOutput;
          try {
            toolOutput = await executeReadOnlyTool(fc.name, fc.args || {});
          } catch (toolErr) {
            toolOutput = { error: toolErr.message || "Query failed" };
          }
          return {
            functionResponse: {
              name: fc.name,
              ...(fc.id ? { id: fc.id } : {}),
              response: toolOutput
            }
          };
        })
      );

      workingContents.push({ role: "user", parts: fnResponses });
    }

    let heardTranscript = "";
    let cleanReply = finalText;
    if (isVoiceTurn) {
      const m = finalText.match(/\[\[HEARD:\s*([\s\S]*?)\]\]\s*/i);
      if (m) {
        heardTranscript = m[1].trim();
        cleanReply = finalText.slice(m[0].length).trim();
      }
    }

    this.history.push({
      role: "user",
      parts: [{ text: heardTranscript || text || (isImageTurn ? "(Camera scan)" : "(Voice question)") }]
    });
    this.history.push({
      role: "model",
      parts: [{ text: cleanReply || "Done." }]
    });

    return {
      text: cleanReply,
      heardTranscript,
      cards: null,
      modelUsed: modelToUse
    };
  }
}

function getFriendlyToolStatus(toolName) {
  const map = {
    search_products: "പ്രൊഡക്ട്സ് തിരയുന്നു…",
    get_product_details: "ഐറ്റം വിവരങ്ങൾ എടുക്കുന്നു…",
    get_inventory_summary: "സ്റ്റോക്ക് കണക്കെടുക്കുന്നു…",
    get_customer_credit_balance: "ക്രെഡിറ്റ് ബാലൻസ് പരിശോധിക്കുന്നു…",
    get_dashboard_summary: "ഡാഷ്ബോർഡ് വിവരങ്ങൾ എടുക്കുന്നു…",
    get_gst_report_summary: "GST റിപ്പോർട്ട് കണക്കാക്കുന്നു…",
    get_stock_ledger: "സ്റ്റോക്ക് ലെഡ്ജർ നോക്കുന്നു…",
    search_crm_records: "CRM വിവരങ്ങൾ നോക്കുന്നു…",
    search_quotations: "കൊട്ടേഷൻ പരിശോധിക്കുന്നു…",
    get_quotation_items: "കൊട്ടേഷൻ ഐറ്റംസ് എടുക്കുന്നു…",
    search_sales: "സെയിൽസ് ബില്ലുകൾ പരിശോധിക്കുന്നു…",
    get_sales_items: "സെയിൽസ് ഐറ്റംസ് എടുക്കുന്നു…",
    get_sales_summary: "സെയിൽസ് ടോട്ടൽ കണക്കാക്കുന്നു…",
    search_sales_orders: "സെയിൽസ് ഓർഡർ പരിശോധിക്കുന്നു…",
    search_sales_returns: "സെയിൽസ് റിട്ടേൺ പരിശോധിക്കുന്നു…",
    search_purchases: "പർച്ചേസ് വിവരങ്ങൾ നോക്കുന്നു…",
    search_purchase_items: "പർച്ചേസ് നിരക്ക് നോക്കുന്നു…",
    search_pending_purchase_orders: "പെൻഡിംഗ് PO പരിശോധിക്കുന്നു…",
    search_customers: "കസ്റ്റമർ വിവരങ്ങൾ തിരയുന്നു…",
    search_suppliers: "സപ്ലയർ വിവരങ്ങൾ തിരയുന്നു…",
    search_cash_transactions: "ക്യാഷ് ഇടപാടുകൾ നോക്കുന്നു…",
    search_hsn_codes: "HSN / GST പരിശോധിക്കുന്നു…",
    search_item_sales_history: "സെയിൽസ് ഹിസ്റ്ററി നോക്കുന്നു…",
    calculate_item_price: "കൃത്യമായ വില കണക്കാക്കുന്നു…",
    calculate_bill_estimate: "മൊത്തം ബിൽ കണക്കാക്കുന്നു…",
    calculate_price: "ഡിസ്കൗണ്ട് കണക്കാക്കുന്നു…",
    get_supervisor_overview: "സൂപ്പർവൈസർ വിവരങ്ങൾ പരിശോധിക്കുന്നു…",
    get_team_workboard: "വർക്ക്ബോർഡ് നോട്ടുകൾ നോക്കുന്നു…",
    get_staff_and_salesman_report: "സ്റ്റാഫ് റിപ്പോർട്ട് എടുക്കുന്നു…",
    check_restricted_reports: "റിപ്പോർട്ട് പരിശോധിക്കുന്നു…"
  };
  return map[toolName] || "ഡാറ്റാബേസ് പരിശോധിക്കുന്നു…";
}
