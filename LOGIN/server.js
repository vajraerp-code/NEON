import express from "express";
import fs from "fs";
import path from "path";
import os from "os";
import axios from "axios";
import FormData from "form-data";
import lamejs from "lamejs";
import puppeteer from "puppeteer";
import dotenv from "dotenv";
import pg from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";

dotenv.config();

const app = express();
app.use(express.json({ limit: "45mb" }));

app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "vajra-api" });
});

app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", process.env.CORS_ORIGIN || "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
});

const PORT = process.env.PORT || 5500;
app.use(express.static(process.cwd()));

// E-Way Bill JSON is prepared locally by this server.  Credentials remain in
// .env so they are never exposed to the browser; submitting to the government
// portal/API is intentionally a separate step.
const EWAY_USERNAME = process.env.EWAY_USERNAME || process.env.EWAY_BILL_USERNAME || "";
const EWAY_JSON_DIRECTORY = path.join(process.cwd(), "eway-json");
const EWAY_PIN_LOCATION_CACHE = new Map();
let nominatimQueue = Promise.resolve();
let lastNominatimRequestAt = 0;

app.get("/eway-login-check", (_req, res) => {
    res.json({
        success: true,
        username: EWAY_USERNAME || "Local server ready"
    });
});

app.post("/eway-distance", async (req, res) => {
    const fromPincode = String(req.body?.fromPincode || "");
    const toPincode = String(req.body?.toPincode || "");
    if (!/^\d{6}$/.test(fromPincode) || !/^\d{6}$/.test(toPincode)) {
        return res.status(400).json({ success: false, message: "Enter valid 6-digit origin and destination PIN codes." });
    }

    try {
        const locatePincode = pincode => {
            const cachedLocation = EWAY_PIN_LOCATION_CACHE.get(pincode);
            if (cachedLocation) return Promise.resolve(cachedLocation);
            const request = nominatimQueue.then(async () => {
                const delay = Math.max(0, 1000 - (Date.now() - lastNominatimRequestAt));
                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                lastNominatimRequestAt = Date.now();
                const response = await axios.get("https://nominatim.openstreetmap.org/search", {
                    params: { postalcode: pincode, country: "India", format: "jsonv2", limit: 1 },
                    headers: { "User-Agent": "VajraLightsEwayBill/1.0" },
                    timeout: 12000
                });
                const location = response.data?.[0];
                if (!location) throw new Error(`Could not locate PIN code ${pincode}.`);
                const coordinates = { latitude: Number(location.lat), longitude: Number(location.lon) };
                if (!Number.isFinite(coordinates.latitude) || !Number.isFinite(coordinates.longitude)) {
                    throw new Error(`Could not read map coordinates for PIN code ${pincode}.`);
                }
                EWAY_PIN_LOCATION_CACHE.set(pincode, coordinates);
                return coordinates;
            });
            nominatimQueue = request.catch(() => {});
            return request;
        };

        const [from, to] = await Promise.all([locatePincode(fromPincode), locatePincode(toPincode)]);
        const routeResponse = await axios.get(
            `https://router.project-osrm.org/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}`,
            { params: { overview: "false", alternatives: "false", steps: "false" }, timeout: 15000 }
        );
        const route = routeResponse.data?.routes?.[0];
        if (!route || !Number.isFinite(route.distance)) throw new Error("No driving route was found between these PIN codes.");

        res.json({ success: true, distanceKm: Math.round(route.distance / 1000) });
    } catch (error) {
        console.error("E-Way distance lookup error:", error.message);
        res.status(502).json({ success: false, message: error.message || "Could not calculate route distance." });
    }
});

app.post("/generate-eway-json", (req, res) => {
    const payload = req.body;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return res.status(400).json({ success: false, message: "A valid E-Way Bill JSON payload is required." });
    }

    try {
        fs.mkdirSync(EWAY_JSON_DIRECTORY, { recursive: true });
        const fileName = "E-WayBill_JSON.json";
        fs.writeFileSync(path.join(EWAY_JSON_DIRECTORY, fileName), JSON.stringify(payload, null, 2), "utf8");
        res.json({ success: true, fileName, jsonData: payload });
    } catch (error) {
        console.error("E-Way JSON generation error:", error.message);
        res.status(500).json({ success: false, message: "Could not save E-Way Bill JSON on the server." });
    }
});

const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const APP_BASE_URL = process.env.APP_BASE_URL || "http://localhost:5500";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_VOICE_MODEL = process.env.GEMINI_VOICE_MODEL || "gemini-3.5-flash";
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
const GEMINI_TTS_VOICE = process.env.GEMINI_TTS_VOICE || "Aoede";
const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash";
const GEMINI_CATALOG_FALLBACK_MODEL = process.env.GEMINI_CATALOG_FALLBACK_MODEL || "gemini-3.1-flash-lite";
const GEMINI_IMAGE_GENERATION_MODEL = process.env.GEMINI_IMAGE_GENERATION_MODEL || "gemini-2.5-flash-image";
const GEMINI_CATALOG_VERIFY_MODEL = process.env.GEMINI_CATALOG_VERIFY_MODEL || GEMINI_IMAGE_MODEL;
const getEnv = (...names) => names.map(name => process.env[name]).find(Boolean) || "";
const NEON_DATABASE_URL = getEnv("NEON_DATABASE_URL");
const NEON_AUTH_JWKS_URL = getEnv("NEON_AUTH_JWKS_URL")
    || "https://ep-wandering-shape-b3m1t5am.neonauth.c-4.ap-southeast-1.aws.neon.tech/neondb/auth/.well-known/jwks.json";
const db = NEON_DATABASE_URL ? new pg.Pool({ connectionString: NEON_DATABASE_URL }) : null;
const neonJwks = NEON_AUTH_JWKS_URL ? createRemoteJWKSet(new URL(NEON_AUTH_JWKS_URL)) : null;

axios.interceptors.response.use(response => response, async error => {
    const status = error.response?.status;
    const config = error.config;
    const primaryModelPath = `/models/${encodeURIComponent(GEMINI_IMAGE_MODEL)}:generateContent`;
    if (
        (status === 429 || status === 503)
        && config?.url?.includes(primaryModelPath)
        && !config.__catalogModelFallbackAttempted
        && GEMINI_CATALOG_FALLBACK_MODEL !== GEMINI_IMAGE_MODEL
    ) {
        console.warn(`Gemini ${status} on ${GEMINI_IMAGE_MODEL}; retrying with ${GEMINI_CATALOG_FALLBACK_MODEL}.`);
        return axios.request({
            ...config,
            url: config.url.replace(primaryModelPath, `/models/${encodeURIComponent(GEMINI_CATALOG_FALLBACK_MODEL)}:generateContent`),
            __catalogModelFallbackAttempted: true
        });
    }
    throw error;
});

const CATALOGUE_COLOURS = [
    "rose gold", "champagne gold", "antique gold", "satin gold", "light gold", "dark gold",
    "stainless steel", "brushed steel", "rosewood", "dark grey", "light grey",
    "red", "green", "blue", "silver", "black", "white", "grey", "gray", "gold",
    "bronze", "brown", "ivory", "beige", "copper", "chrome", "nickel", "brass",
    "orange", "yellow", "purple", "pink"
];

function extractCatalogueColour(value) {
    const text = String(value || "").toLowerCase().replace(/[_/-]+/g, " ");
    const colour = CATALOGUE_COLOURS.find(name => new RegExp(`\\b${name.replace(/ /g, "\\s+")}\\b`, "i").test(text));
    if (!colour) return "";
    return colour === "gray" ? "grey" : colour;
}

function extractModuleSize(value) {
    const match = String(value || "").match(/\b(\d{1,2})\s*(?:m|module(?:s)?)\b/i);
    return match ? Number(match[1]) : 0;
}

function hasCompatibleCatalogueEvidence(row, candidate) {
    const candidateText = `${candidate.item_name || ""} ${candidate.description || ""}`;
    const candidateColour = extractCatalogueColour(candidateText);
    const observedColour = extractCatalogueColour(row.observed_colour);
    if (candidateColour && observedColour && candidateColour !== observedColour) return false;

    const candidateModules = extractModuleSize(candidateText);
    const observedModules = extractModuleSize(row.observed_module_size);
    if (candidateModules && observedModules && candidateModules !== observedModules) return false;
    return true;
}

function parseModelJson(rawText, fallback = {}) {
    const text = String(rawText || "").trim();
    if (!text) return fallback;
    try {
        return JSON.parse(text);
    } catch (_) {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start >= 0 && end > start) {
            try {
                return JSON.parse(text.slice(start, end + 1));
            } catch (_) {}
        }
    }
    return fallback;
}

function getGeminiText(response) {
    return (response?.data?.candidates?.[0]?.content?.parts || [])
        .map(part => part.text || "")
        .join("")
        .trim();
}

function getGroundingSources(response) {
    const chunks = response?.data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    return [...new Map(chunks
        .map(chunk => chunk?.web)
        .filter(web => web?.uri)
        .map(web => [web.uri, {
            title: String(web.title || "Web source").slice(0, 200),
            url: String(web.uri).slice(0, 1500)
        }])).values()].slice(0, 8);
}

function formatNumber(raw) {
    let num = String(raw || "").replace(/\D/g, "").replace(/^0+/, "");
    if (num.length === 10) num = "91" + num;
    return num;
}

function wavBufferFromPcm(pcmBuffer, channels = 1, sampleRate = 24000, bitsPerSample = 16) {
    const header = Buffer.alloc(44);
    const byteRate = sampleRate * channels * bitsPerSample / 8;
    const blockAlign = channels * bitsPerSample / 8;

    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcmBuffer.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcmBuffer.length, 40);

    return Buffer.concat([header, pcmBuffer]);
}

function mp3BufferFromPcm(pcmBuffer, channels = 1, sampleRate = 24000, kbps = 64) {
    const sampleBytes = pcmBuffer.buffer.slice(pcmBuffer.byteOffset, pcmBuffer.byteOffset + pcmBuffer.length);
    const samples = new Int16Array(sampleBytes, 0, Math.floor(pcmBuffer.length / 2));
    const encoder = new lamejs.Mp3Encoder(channels, sampleRate, kbps);
    const chunks = [];
    const blockSize = 1152;

    for (let i = 0; i < samples.length; i += blockSize) {
        const block = samples.subarray(i, i + blockSize);
        const mp3 = encoder.encodeBuffer(block);
        if (mp3.length) chunks.push(Buffer.from(mp3));
    }

    const final = encoder.flush();
    if (final.length) chunks.push(Buffer.from(final));
    return Buffer.concat(chunks);
}

function getInteractionAudioData(data) {
    return data?.output_audio?.data
        || data?.outputAudio?.data
        || data?.output?.audio?.data
        || data?.response?.output_audio?.data
        || "";
}

async function requireNeonUser(req, res) {
    const authorization = String(req.headers.authorization || "");
    if (!authorization.startsWith("Bearer ")) {
        res.status(401).json({ error: "A signed-in Neon user is required" });
        return null;
    }
    if (!neonJwks || !db) {
        res.status(503).json({ error: "Neon authentication is not configured on the server" });
        return null;
    }
    try {
        const token = authorization.slice(7);
        const { payload } = await jwtVerify(token, neonJwks);
        const userId = String(payload.sub || "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
            throw new Error("Invalid authenticated user");
        }
        const result = await db.query(
            'select id, email, "emailVerified" as email_verified from neon_auth."user" where id = $1 and banned is not true',
            [userId]
        );
        const user = result.rows[0];
        if (!user?.email) throw new Error("Authenticated user not found");
        return user;
    } catch (_) {
        res.status(401).json({ error: "Your Neon login session is invalid or expired" });
        return null;
    }
}

app.post("/api/login-email", async (req, res) => {
    if (!db) return res.status(503).json({ error: "Neon database is not configured on the server" });
    const fullName = String(req.body?.fullName || "").trim().toUpperCase().slice(0, 200);
    if (!fullName) return res.status(400).json({ error: "Full name is required" });
    try {
        const result = await db.query(
            "select lower(trim(email)) as email from public.user_profiles where upper(trim(full_name)) = $1 and email is not null and trim(email) <> '' limit 1",
            [fullName]
        );
        const email = result.rows[0]?.email || null;
        if (!email) return res.status(404).json({ error: "Full name not found" });
        res.json({ email });
    } catch (error) {
        console.error("Neon login email lookup error:", error.message);
        res.status(500).json({ error: "Could not look up user" });
    }
});

app.post("/api/profile", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    const fullName = String(req.body?.fullName || "").trim().toUpperCase().slice(0, 200);
    try {
        const existing = await db.query(
            "select id, email, full_name, role, approved, auth_user_id from public.user_profiles where lower(email) = lower($1) limit 1",
            [user.email]
        );
        let profile = existing.rows[0];
        if (profile) {
            if (profile.auth_user_id && profile.auth_user_id !== user.id) {
                return res.status(409).json({ error: "This email is already linked to a different Neon account" });
            }
            const linked = await db.query(
                "update public.user_profiles set auth_user_id = $1 where id = $2 returning id, email, full_name, role, approved",
                [user.id, profile.id]
            );
            profile = linked.rows[0];
        } else {
            if (!fullName) return res.status(400).json({ error: "A full name is required for a new account" });
            const created = await db.query(
                "insert into public.user_profiles (id, email, full_name, role, approved, auth_user_id) values ($1, $2, $3, 'PENDING', false, $1) returning id, email, full_name, role, approved",
                [user.id, user.email.toLowerCase(), fullName]
            );
            profile = created.rows[0];
        }
        res.json({ profile });
    } catch (error) {
        if (error.code === "23505") return res.status(409).json({ error: "That full name is already in use" });
        console.error("Neon profile link error:", error.message);
        res.status(500).json({ error: "Could not load your profile" });
    }
});

app.post("/api/product-image-review-history", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    const itemCodes = [...new Set((Array.isArray(req.body?.itemCodes) ? req.body.itemCodes : [])
        .map(value => String(value || "").slice(0, 100))
        .filter(Boolean))].slice(0, 250);
    if (!itemCodes.length) return res.json({ reviews: [] });
    try {
        const result = await db.query(
            "select item_code, decision, image_sha256, verification_verdict, verification_confidence, created_at from public.product_image_ai_reviews where item_code = any($1::text[]) and image_sha256 is not null order by created_at desc limit 1000",
            [itemCodes]
        );
        res.json({ reviews: result.rows });
    } catch (error) {
        console.error("Neon review history error:", error.message);
        res.status(500).json({ error: "Could not load image review history" });
    }
});

app.post("/api/product-image-review", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    const input = req.body || {};
    const validDecisions = new Set(["accepted", "rejected", "ai_blocked", "generated_accepted"]);
    const validSourceTypes = new Set(["catalogue_crop", "official_url", "ai_generated", "manual"]);
    if (!input.item_code || !validDecisions.has(input.decision) || !validSourceTypes.has(input.source_type)) {
        return res.status(400).json({ error: "Invalid product image review" });
    }
    const payload = {
        item_code: String(input.item_code).slice(0, 100),
        item_name: String(input.item_name || "").slice(0, 300) || null,
        brand: String(input.brand || "").slice(0, 160) || null,
        decision: input.decision,
        source_type: input.source_type,
        image_url: String(input.image_url || "").slice(0, 2000) || null,
        image_sha256: /^[a-f0-9]{64}$/i.test(String(input.image_sha256 || "")) ? String(input.image_sha256).toLowerCase() : null,
        catalogue_page: Number.isInteger(Number(input.catalogue_page)) && Number(input.catalogue_page) > 0 ? Number(input.catalogue_page) : null,
        catalogue_code: String(input.catalogue_code || "").slice(0, 160) || null,
        catalogue_confidence: input.catalogue_confidence !== null && input.catalogue_confidence !== undefined && input.catalogue_confidence !== "" && Number.isFinite(Number(input.catalogue_confidence))
            ? Math.max(0, Math.min(1, Number(input.catalogue_confidence))) : null,
        verification_verdict: String(input.verification_verdict || "").slice(0, 40) || null,
        verification_confidence: input.verification_confidence !== null && input.verification_confidence !== undefined && input.verification_confidence !== "" && Number.isFinite(Number(input.verification_confidence))
            ? Math.max(0, Math.min(1, Number(input.verification_confidence))) : null,
        web_supported: input.web_supported === true,
        official_source_found: input.official_source_found === true,
        verification_reason: String(input.verification_reason || "").slice(0, 2000) || null,
        hard_conflicts: Array.isArray(input.hard_conflicts) ? input.hard_conflicts.slice(0, 20) : [],
        matched_attributes: Array.isArray(input.matched_attributes) ? input.matched_attributes.slice(0, 30) : [],
        evidence_sources: Array.isArray(input.evidence_sources) ? input.evidence_sources.slice(0, 12) : [],
        visual_observation: input.visual_observation && typeof input.visual_observation === "object" ? input.visual_observation : {},
        model_name: String(input.model_name || "").slice(0, 160) || null,
        reviewed_by: user.id
    };
    try {
        const columns = Object.keys(payload);
        const values = Object.values(payload);
        const placeholders = values.map((_, index) => `$${index + 1}`).join(", ");
        const result = await db.query(
            `insert into public.product_image_ai_reviews (${columns.join(", ")}) values (${placeholders}) returning id, created_at`,
            values
        );
        res.status(201).json({ review: result.rows[0] });
    } catch (error) {
        console.error("Neon review write error:", error.message);
        res.status(500).json({ error: "Could not save image review" });
    }
});

async function generatePDF(id, type) {
    const browser = await puppeteer.launch({
        headless: "new",
        args: ["--no-sandbox"]
    });

    const page = await browser.newPage();

    const url = `${APP_BASE_URL}/print.html?id=${id}&type=${type}`;
    await page.goto(url, { waitUntil: "networkidle0" });

    const file = path.join(os.tmpdir(), `bill-${Date.now()}.pdf`);

    await page.pdf({
        path: file,
        format: "A4",
        printBackground: true
    });

    await browser.close();
    return file;
}

async function uploadMedia(file, options = {}) {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", fs.createReadStream(file), options);

    const res = await axios.post(
        `https://graph.facebook.com/v23.0/${PHONE_NUMBER_ID}/media`,
        form,
        {
            headers: {
                Authorization: `Bearer ${WHATSAPP_TOKEN}`,
                ...form.getHeaders()
            }
        }
    );

    return res.data.id;
}

async function sendDocument(to, mediaId) {
    return axios.post(
        `https://graph.facebook.com/v23.0/${PHONE_NUMBER_ID}/messages`,
        {
            messaging_product: "whatsapp",
            to,
            type: "document",
            document: {
                id: mediaId,
                filename: "Invoice.pdf",
                caption: "Thank you for shopping with VAJRA LIGHTS"
            }
        },
        {
            headers: {
                Authorization: `Bearer ${WHATSAPP_TOKEN}`,
                "Content-Type": "application/json"
            }
        }
    );
}

app.post("/api/send-whatsapp-bill", async (req, res) => {
    let tempFile;

    try {
        const { id, type, mobile } = req.body;

        if (!id || !type || !mobile) {
            return res.status(400).json({ error: "Missing data" });
        }

        const to = formatNumber(mobile);

        tempFile = await generatePDF(id, type);
        const mediaId = await uploadMedia(tempFile);

        await sendDocument(to, mediaId);

        fs.unlinkSync(tempFile);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        if (tempFile && fs.existsSync(tempFile)) fs.unlinkSync(tempFile);

        res.status(500).json({
            error: err.response?.data?.error?.message || err.message
        });
    }
});

app.post("/api/gemini-voice", async (req, res) => {
    try {
        const { audioBase64, mimeType, languageCode } = req.body || {};

        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }

        if (!audioBase64) {
            return res.status(400).json({ error: "Missing audioBase64" });
        }

        const languageName = languageCode === "ml-IN" ? "Malayalam" : "Indian English";
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_VOICE_MODEL)}:generateContent`;

        const geminiRes = await axios.post(
            endpoint,
            {
                contents: [{
                    parts: [
                        {
                            text: `Transcribe this billing voice command in ${languageName}. Return only the spoken item name and quantity text. Do not add explanation.`
                        },
                        {
                            inlineData: {
                                mimeType: mimeType || "audio/webm",
                                data: audioBase64
                            }
                        }
                    ]
                }]
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY
                },
                timeout: 45000
            }
        );

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const transcript = parts.map(part => part.text || "").join(" ").trim();

        res.json({
            transcript,
            alternatives: transcript ? [{ transcript, confidence: 0 }] : [],
            model: GEMINI_VOICE_MODEL
        });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Gemini voice failed";
        console.error("Gemini voice error:", err.response?.data || err.message);
        res.status(500).json({
            error: status ? `Gemini ${status}: ${message}` : message
        });
    }
});

app.post("/api/customer-suggestion-voice", async (req, res) => {
    try {
        const { text, customerName } = req.body || {};
        const script = String(text || "").trim();

        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!script) {
            return res.status(400).json({ error: "Suggestion text is required" });
        }
        if (script.length > 5000) {
            return res.status(400).json({ error: "Suggestion text is too long for voice generation" });
        }

        const prompt = [
            "Perform the following Malayalam message as a natural WhatsApp voice note.",
            "Voice: a warm, cheerful, friendly Kerala woman speaking to a valued customer.",
            "Emotion: genuinely happy and welcoming, with a gentle smile audible in the voice; never robotic, flat, dramatic, or announcer-like.",
            "Delivery: conversational and expressive, with natural Malayalam rhythm, short pauses at punctuation, and light emphasis on helpful product suggestions.",
            "Pronunciation: pronounce every Malayalam word clearly and correctly. Do not rush, swallow syllables, spell out words, or use a foreign accent.",
            "Pace: relaxed and easy to understand, suitable for listening once on WhatsApp.",
            "Do not add, remove, translate, or paraphrase any words from the message.",
            customerName ? `The customer name is ${String(customerName).slice(0, 120)}.` : "",
            "",
            script
        ].filter(Boolean).join("\n");

        const geminiRes = await axios.post(
            "https://generativelanguage.googleapis.com/v1beta/interactions",
            {
                model: GEMINI_TTS_MODEL,
                input: prompt,
                response_format: { type: "audio" },
                generation_config: {
                    speech_config: [
                        { voice: GEMINI_TTS_VOICE }
                    ]
                }
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY
                },
                timeout: 120000,
                maxBodyLength: Infinity
            }
        );

        const audioBase64 = getInteractionAudioData(geminiRes.data);
        if (!audioBase64) throw new Error("Gemini TTS returned no audio");

        const mp3 = mp3BufferFromPcm(Buffer.from(audioBase64, "base64"));
        const filename = `vajra-suggestion-${Date.now()}.mp3`;
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("X-TTS-Model", GEMINI_TTS_MODEL);
        res.setHeader("X-TTS-Voice", GEMINI_TTS_VOICE);
        res.send(mp3);
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Customer suggestion voice generation failed";
        console.error("Customer suggestion TTS error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message,
            model: GEMINI_TTS_MODEL,
            voice: GEMINI_TTS_VOICE
        });
    }
});

app.post("/api/quotation-list-scan", async (req, res) => {
    try {
        const { imageBase64, mimeType } = req.body || {};
        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!imageBase64) {
            return res.status(400).json({ error: "A handwritten-list image is required" });
        }

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_IMAGE_MODEL)}:generateContent`;
        const prompt = `Read this customer's handwritten quotation/material list with extreme care.
The handwriting may contain English, Malayalam, brand names, electrical terms, lighting terms, abbreviations, model codes and dimensions.
Return every visible requested line in reading order. Do not invent missing text and do not calculate prices.
For ditto marks, repeated quantities or obvious continuations, resolve them only when visually clear.
Return JSON only as an array. Each item must have:
- raw_name: the item description exactly as understood, including brand/model/colour/size
- quantity: numeric requested quantity; use 1 only when no quantity is visible
- unit: visible unit such as pcs, box, meter, set, or empty string
- handwritten_text: best literal transcription of that line
- confidence: number from 0 to 1
- note: short uncertainty note or empty string`;

        const geminiRes = await axios.post(endpoint, {
            contents: [{ parts: [
                { text: prompt },
                { inlineData: { mimeType: mimeType || "image/jpeg", data: imageBase64 } }
            ] }],
            generationConfig: {
                temperature: 0.1,
                responseMimeType: "application/json"
            }
        }, {
            headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
            timeout: 60000
        });

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const rawText = parts.map(part => part.text || "").join("").trim();
        const parsed = JSON.parse(rawText || "[]");
        const rows = (Array.isArray(parsed) ? parsed : parsed.items || []).slice(0, 100).map(row => ({
            raw_name: String(row.raw_name || row.handwritten_text || "").trim(),
            quantity: Math.max(0.01, Number(row.quantity) || 1),
            unit: String(row.unit || "").trim(),
            handwritten_text: String(row.handwritten_text || row.raw_name || "").trim(),
            confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0)),
            note: String(row.note || "").trim()
        })).filter(row => row.raw_name);

        res.json({ items: rows, model: GEMINI_IMAGE_MODEL });
    } catch (err) {
        const status = err.response?.status;
        const message = err.response?.data?.error?.message || err.message || "Handwritten list scan failed";
        console.error("Quotation list scan error:", err.response?.data || err.message);
        res.status(500).json({ error: status ? `Gemini ${status}: ${message}` : message });
    }
});

function normalizePurchaseBillDate(rawDate) {
    const value = String(rawDate || "").trim();
    if (!value) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const dmy = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
    if (dmy) {
        const day = String(Number(dmy[1])).padStart(2, "0");
        const month = String(Number(dmy[2])).padStart(2, "0");
        const yearNum = Number(dmy[3]);
        const year = yearNum < 100 ? String(2000 + yearNum) : String(yearNum);
        if (Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31) {
            return `${year}-${month}-${day}`;
        }
    }
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString().slice(0, 10);
    }
    return "";
}

function normalizePurchaseBillGstin(raw) {
    return String(raw || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 20);
}

function toSafeNumber(value, fallback = 0) {
    if (value === null || value === undefined || value === "") return fallback;
    const cleaned = typeof value === "string" ? value.replace(/[,₹\s%]/g, "") : value;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
}

function recoverTruncatedBillJson(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return {};
    const parsed = parseModelJson(text, null);
    if (parsed && typeof parsed === "object") return parsed;

    const result = { invoice: {}, items: [], warnings: ["Bill output was very long and partially truncated; please verify the last few rows."] };
    const invMatch = text.match(/"invoice"\s*:\s*(\{[\s\S]*?\})\s*,\s*"items"/);
    if (invMatch) {
        try { result.invoice = JSON.parse(invMatch[1]); } catch (_) {}
    }
    const itemsIdx = text.indexOf('"items"');
    if (itemsIdx >= 0) {
        const arrStart = text.indexOf("[", itemsIdx);
        if (arrStart >= 0) {
            const slice = text.slice(arrStart + 1);
            let depth = 0, inStr = false, esc = false, objStart = -1;
            for (let i = 0; i < slice.length; i++) {
                const ch = slice[i];
                if (inStr) {
                    if (esc) { esc = false; }
                    else if (ch === "\\") { esc = true; }
                    else if (ch === '"') { inStr = false; }
                    continue;
                }
                if (ch === '"') { inStr = true; continue; }
                if (ch === "{") {
                    if (depth === 0) objStart = i;
                    depth++;
                } else if (ch === "}") {
                    depth--;
                    if (depth === 0 && objStart >= 0) {
                        try {
                            result.items.push(JSON.parse(slice.slice(objStart, i + 1)));
                        } catch (_) {}
                        objStart = -1;
                    }
                }
            }
        }
    }
    return result;
}

function snapIndianGstSlab(pct) {
    const slabs = [0, 3, 5, 12, 18, 28];
    for (const slab of slabs) {
        if (Math.abs(pct - slab) <= 0.45) return slab;
    }
    return Number(pct.toFixed(2));
}

function isNear(a, b, relTol = 0.02, absTol = 0.05) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    const diff = Math.abs(a - b);
    return diff <= absTol || diff / Math.max(Math.abs(a), Math.abs(b), 1) <= relTol;
}

function reconcilePurchaseBillPricing(invoice, rawItems, warnings) {
    const expectedBillGrand = invoice.invoice_amount > 0
        ? Math.max(0, invoice.invoice_amount + invoice.special_discount - invoice.round_off - invoice.other_charges)
        : 0;

    // Pass 1: clean raw row fields and resolve per-row GST%.
    const rows = (Array.isArray(rawItems) ? rawItems : []).slice(0, 250).map(row => {
        const qty = Math.max(0, toSafeNumber(row.quantity, 0)) || 1;
        const rawPrice = Math.max(0, toSafeNumber(row.price, 0));
        const discPct = Math.max(0, Math.min(100, toSafeNumber(row.discount_percent, 0)));
        const discAmt = Math.max(0, toSafeNumber(row.discount_amount, 0));
        const taxableAmt = Math.max(0, toSafeNumber(row.taxable_amount, 0));
        const gstAmt = Math.max(0, toSafeNumber(row.gst_amount, 0));
        const lineTotal = Math.max(0, toSafeNumber(row.line_total, 0));
        const cgst = Math.max(0, toSafeNumber(row.cgst_percent, 0));
        const sgst = Math.max(0, toSafeNumber(row.sgst_percent, 0));
        const igst = Math.max(0, toSafeNumber(row.igst_percent, 0));
        let gstPct = Math.max(0, toSafeNumber(row.gst_percent, 0));

        if (gstPct === 0) {
            if (cgst + sgst > 0) gstPct = cgst + sgst;
            else if (igst > 0) gstPct = igst;
            else if (taxableAmt > 0 && gstAmt > 0) gstPct = snapIndianGstSlab((gstAmt / taxableAmt) * 100);
            else if (taxableAmt > 0 && lineTotal > taxableAmt * 1.01) {
                const inferred = ((lineTotal - taxableAmt) / taxableAmt) * 100;
                if (inferred <= 30) gstPct = snapIndianGstSlab(inferred);
            }
        } else if (cgst > 0 && sgst > 0 && Math.abs(gstPct - cgst) < 0.01 && Math.abs(cgst - sgst) < 0.01) {
            gstPct = cgst + sgst;
        }

        return {
            row,
            qty,
            rawPrice,
            discPct,
            discAmt,
            taxableAmt,
            gstAmt,
            lineTotal,
            gstPct,
            rateIncludesGst: row.rate_includes_gst === true || invoice.rate_includes_gst === true,
            rateIsAfterDiscount: row.rate_is_after_discount === true,
            lineTotalIncludesGst: row.line_total_includes_gst
        };
    }).filter(r => r.row.item_name || r.row.item_code || r.row.hsn_code);

    // Detect invoice-wide whether printed line_total is pre-GST or GST-inclusive.
    let lineTotalsArePreGst = false;
    let lineTotalsAreInclusive = false;
    const rowsWithLineTotal = rows.filter(r => r.lineTotal > 0);
    if (rowsWithLineTotal.length > 0) {
        const sumLT = rowsWithLineTotal.reduce((s, r) => s + r.lineTotal, 0);
        const sumLTPlusGst = rowsWithLineTotal.reduce((s, r) => s + r.lineTotal * (1 + r.gstPct / 100), 0);
        const rowsWithBoth = rows.filter(r => r.taxableAmt > 0 && r.lineTotal > 0 && r.gstPct > 0);

        if (rowsWithBoth.length > 0) {
            const inclusiveVotes = rowsWithBoth.filter(r => isNear(r.lineTotal, r.taxableAmt * (1 + r.gstPct / 100), 0.025, 0.2)).length;
            const preGstVotes = rowsWithBoth.filter(r => isNear(r.lineTotal, r.taxableAmt, 0.015, 0.1)).length;
            if (inclusiveVotes > preGstVotes) lineTotalsAreInclusive = true;
            else if (preGstVotes > inclusiveVotes) lineTotalsArePreGst = true;
        }

        if (!lineTotalsAreInclusive && !lineTotalsArePreGst && expectedBillGrand > 0 && sumLT > 0) {
            const errIncl = Math.abs(sumLT - expectedBillGrand) / expectedBillGrand;
            const errPre = Math.abs(sumLTPlusGst - expectedBillGrand) / expectedBillGrand;
            if (errPre < 0.025 && errPre < errIncl * 0.5) {
                lineTotalsArePreGst = true;
            } else if (errIncl < 0.025) {
                lineTotalsAreInclusive = true;
            }
        }
    }

    // Guard against Gemini copying GST-inclusive Total Amount into taxable_amount on every row.
    let taxableColumnIsActuallyInclusive = false;
    const rowsWithTaxable = rows.filter(r => r.taxableAmt > 0);
    if (rowsWithTaxable.length > 0) {
        const sumTaxableCol = rowsWithTaxable.reduce((s, r) => s + r.taxableAmt, 0);
        const sumTaxablePlusGst = rowsWithTaxable.reduce((s, r) => s + r.taxableAmt * (1 + r.gstPct / 100), 0);
        if (
            invoice.taxable_total > 0
            && invoice.invoice_amount > invoice.taxable_total * 1.01
            && isNear(sumTaxableCol, expectedBillGrand || invoice.invoice_amount, 0.025, 1)
            && !isNear(sumTaxableCol, invoice.taxable_total, 0.03, 1)
        ) {
            taxableColumnIsActuallyInclusive = true;
        } else if (
            expectedBillGrand > 0
            && sumTaxablePlusGst > sumTaxableCol * 1.01
            && isNear(sumTaxableCol, expectedBillGrand, 0.02, 1)
            && !isNear(sumTaxablePlusGst, expectedBillGrand, 0.04, 1)
        ) {
            taxableColumnIsActuallyInclusive = true;
        }
    }

    // Pass 2: compute exact pre-GST, pre-discount unit rate for every row.
    let adjustedInclusiveCount = 0;
    let adjustedLineTotalAsPriceCount = 0;

    const normalized = rows.map(r => {
        const { row, qty, rawPrice, discAmt, gstAmt, lineTotal, gstPct } = r;
        let discPct = r.discPct;
        const gstFactor = gstPct > 0 ? 1 + gstPct / 100 : 1;

        let trueTaxable = 0;
        if (r.taxableAmt > 0) {
            trueTaxable = taxableColumnIsActuallyInclusive && gstPct > 0
                ? r.taxableAmt / gstFactor
                : r.taxableAmt;
        } else if (lineTotal > 0) {
            const rowLinePreGst = r.lineTotalIncludesGst === false
                ? true
                : (r.lineTotalIncludesGst === true ? false : lineTotalsArePreGst);
            trueTaxable = (!rowLinePreGst && gstPct > 0) ? lineTotal / gstFactor : lineTotal;
        } else if (gstAmt > 0 && gstPct > 0) {
            trueTaxable = gstAmt / (gstPct / 100);
        }

        let price = rawPrice;
        const discFactor = (discPct > 0 && discPct < 100) ? (1 - discPct / 100) : 1;

        if (trueTaxable > 0 && qty > 0) {
            const unitNetExcl = trueTaxable / qty;
            const unitGrossExcl = unitNetExcl / discFactor;

            if (price <= 0) {
                price = unitGrossExcl;
            } else if (isNear(price, unitGrossExcl, 0.015, 0.05) && !r.rateIncludesGst && !r.rateIsAfterDiscount) {
                // Already exact pre-GST, pre-discount unit rate.
            } else if (gstPct > 0 && isNear(price / gstFactor, unitGrossExcl, 0.02, 0.05)) {
                // Rate column included GST; strip GST to avoid double taxation.
                price = price / gstFactor;
                adjustedInclusiveCount++;
            } else if (discPct > 0 && isNear(price, unitNetExcl, 0.015, 0.05)) {
                // Rate was net-after-discount; convert back to pre-discount so software doesn't double-discount.
                price = unitGrossExcl;
            } else if (discPct > 0 && gstPct > 0 && isNear(price / gstFactor, unitNetExcl, 0.02, 0.05)) {
                // Rate was inclusive & post-discount.
                price = unitGrossExcl;
                adjustedInclusiveCount++;
            } else if (qty > 1 && (isNear(price, trueTaxable, 0.025, 0.1) || (lineTotal > 0 && isNear(price, lineTotal, 0.025, 0.1)))) {
                // Line Total / Total Amount was mistakenly placed into unit price!
                price = unitGrossExcl;
                adjustedLineTotalAsPriceCount++;
            } else if (discPct === 0 && discAmt > 0 && isNear(qty * price - discAmt, trueTaxable, 0.025, 0.15)) {
                discPct = (discAmt / (qty * price)) * 100;
            } else if (discPct === 0 && discAmt > 0 && gstPct > 0 && isNear((qty * price - discAmt) / gstFactor, trueTaxable, 0.025, 0.15)) {
                price = price / gstFactor;
                discPct = ((discAmt / gstFactor) / (qty * price)) * 100;
                adjustedInclusiveCount++;
            } else if (
                discPct === 0
                && !r.rateIncludesGst
                && qty * price > trueTaxable + 0.05
                && (qty * price - trueTaxable) / (qty * price) <= 0.75
                && !(gstPct > 0 && isNear((qty * price) / gstFactor, trueTaxable, 0.025, 0.15))
            ) {
                // Genuine unlabelled line discount (gross > taxable).
                discPct = ((qty * price - trueTaxable) / (qty * price)) * 100;
            } else {
                // Fallback: reconcile unit rate directly from verified pre-GST taxable value.
                const prevPrice = price;
                price = unitGrossExcl;
                if (gstPct > 0 && isNear(prevPrice / gstFactor, unitGrossExcl, 0.05, 0.5)) {
                    adjustedInclusiveCount++;
                } else if (qty > 1 && prevPrice > unitGrossExcl * 1.5) {
                    adjustedLineTotalAsPriceCount++;
                }
            }
        } else if (price > 0) {
            if (r.rateIncludesGst && gstPct > 0) {
                price = price / gstFactor;
                adjustedInclusiveCount++;
            }
            if (discPct === 0 && discAmt > 0 && qty * price > 0 && discAmt <= qty * price) {
                discPct = (discAmt / (qty * price)) * 100;
            }
        }

        return {
            hsn_code: String(row.hsn_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16),
            item_code: String(row.item_code || "").trim().toUpperCase().slice(0, 80),
            barcode: String(row.barcode || "").trim().toUpperCase().slice(0, 80),
            item_name: String(row.item_name || "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, 240),
            quantity: Number(qty.toFixed(3)),
            unit: String(row.unit || "").trim().toUpperCase().slice(0, 20),
            price: Number(Math.max(0, price).toFixed(4)),
            discount_percent: Number(Math.max(0, Math.min(100, discPct)).toFixed(2)),
            gst_percent: Number(gstPct.toFixed(2)),
            taxable_amount: Number((trueTaxable || (qty * price * (1 - discPct / 100))).toFixed(2)),
            line_total: Number(lineTotal.toFixed(2)),
            mrp: Number(toSafeNumber(row.mrp, 0).toFixed(2)),
            confidence: Math.max(0, Math.min(1, toSafeNumber(row.confidence, 0.8))),
            note: String(row.note || "").trim().slice(0, 200)
        };
    });

    // Pass 3: Invoice-level anti-double-tax safeguard!
    // If sum(qty * price * (1 - disc%)) already equals the bill's final Grand Total (with GST),
    // then prices STILL have GST baked in and must be divided by (1 + gst%/100).
    if (normalized.length > 0 && expectedBillGrand > 0) {
        const calcTaxableSum = normalized.reduce((s, it) => s + it.quantity * it.price * (1 - it.discount_percent / 100), 0);
        const calcGrandSum = normalized.reduce((s, it) => s + it.quantity * it.price * (1 - it.discount_percent / 100) * (1 + it.gst_percent / 100), 0);

        if (calcGrandSum > calcTaxableSum * 1.01) {
            const errIfPreGst = Math.abs(calcGrandSum - expectedBillGrand) / expectedBillGrand;
            const errIfStillInclusive = Math.abs(calcTaxableSum - expectedBillGrand) / expectedBillGrand;
            const matchesInvoiceTotalNotTaxable = invoice.taxable_total > 0
                && isNear(calcTaxableSum, expectedBillGrand, 0.025, 1)
                && !isNear(calcTaxableSum, invoice.taxable_total, 0.04, 1);

            if ((errIfStillInclusive < 0.025 && errIfPreGst > 0.04) || matchesInvoiceTotalNotTaxable) {
                normalized.forEach(it => {
                    if (it.gst_percent > 0 && it.price > 0) {
                        const gstFactor = 1 + it.gst_percent / 100;
                        it.price = Number((it.price / gstFactor).toFixed(4));
                        it.taxable_amount = Number((it.quantity * it.price * (1 - it.discount_percent / 100)).toFixed(2));
                    }
                });
                adjustedInclusiveCount = normalized.filter(it => it.gst_percent > 0).length;
            }
        }
    }

    if (adjustedInclusiveCount > 0) {
        warnings.push(`Auto-converted ${adjustedInclusiveCount} GST-inclusive rate/amount row${adjustedInclusiveCount === 1 ? "" : "s"} to pre-GST unit rate to prevent double GST.`);
    }
    if (adjustedLineTotalAsPriceCount > 0) {
        warnings.push(`Auto-derived unit rate from line total on ${adjustedLineTotalAsPriceCount} row${adjustedLineTotalAsPriceCount === 1 ? "" : "s"}.`);
    }

    return normalized;
}

app.post("/api/purchase-bill-scan", async (req, res) => {
    try {
        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }

        const body = req.body || {};
        let rawFiles = Array.isArray(body.files) ? body.files : [];
        if (!rawFiles.length && body.imageBase64) {
            rawFiles = [{ data: body.imageBase64, mimeType: body.mimeType || "image/jpeg", name: body.fileName || "bill.jpg" }];
        }

        const allowedMimeTypes = new Set([
            "image/jpeg",
            "image/jpg",
            "image/png",
            "image/webp",
            "image/heic",
            "image/heif",
            "application/pdf"
        ]);

        const preparedFiles = rawFiles
            .slice(0, 6)
            .map(file => {
                const rawData = String(file?.data || file?.base64 || "").replace(/^data:[^;]+;base64,/, "").trim();
                const mimeType = String(file?.mimeType || "image/jpeg").toLowerCase().trim();
                return {
                    data: rawData,
                    mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType
                };
            })
            .filter(file => file.data && allowedMimeTypes.has(file.mimeType));

        if (!preparedFiles.length) {
            return res.status(400).json({ error: "Upload at least one clear purchase bill image (JPG, PNG, WebP) or PDF." });
        }

        const prompt = `You are an expert Indian GST purchase-invoice data extraction system for an electrical, lighting, and plumbing shop (VAJRA LIGHTS).
Carefully inspect the ENTIRE layout and columns of the attached supplier invoice / tax invoice / bill photo(s) or PDF BEFORE extracting numbers. Different suppliers use very different invoice templates!

CRITICAL PRICING & GST RULES (NEVER CAUSE DOUBLE TAX!):
Our software calculates EVERY row as:
  Taxable Total = quantity * price * (1 - discount_percent / 100)
  Total + GST   = Taxable Total * (1 + gst_percent / 100)
Therefore, "price" MUST ALWAYS be the PER-UNIT rate BEFORE line discount and BEFORE GST (pre-tax unit rate)!
- NEVER copy the "Total", "Total Amount", "Net Amount", or "Amount" column (the line total for all qty, or the post-GST total) into "price"!
- If the bill has BOTH an "Incl. of Tax" / "MRP" column AND a pre-tax "Rate" column (e.g., Tally invoices), ALWAYS put the pre-tax "Rate" in "price" and set rate_includes_gst = false.
- If the bill ONLY prints a GST-inclusive unit rate (or only a GST-inclusive Total Amount), divide out GST OR put the printed unit rate and set rate_includes_gst = true so our server strips GST cleanly.
- If the bill prints a "Net Rate" (already after discount), set rate_is_after_discount = true (or put the pre-discount rate in "price").
- ALWAYS verify your math on every row: quantity * price * (1 - discount_percent/100) should equal taxable_amount, and taxable_amount * (1 + gst_percent/100) should equal the GST-inclusive line total!

OTHER CRITICAL RULES:
1. SUPPLIER vs BUYER:
   - Extract the SELLER / SUPPLIER's GSTIN (15-character Indian GSTIN), supplier business name, and supplier address (usually at the top letterhead).
   - NEVER extract the buyer/customer/bill-to/consignee ("VAJRA LIGHTS" or the receiving shop) as the supplier.
2. INVOICE HEADER:
   - invoice_number: exact invoice/bill number as printed.
   - invoice_date: convert to YYYY-MM-DD format. Indian invoices use DD/MM/YYYY or DD-MM-YYYY (e.g., 09/12/2026 -> 2026-12-09).
   - invoice_amount: the final Grand Total / Net Invoice Value printed on the bill.
   - taxable_total: the bill's total taxable value BEFORE GST (from subtotal / HSN summary), 0 if absent.
   - tax_total: the bill's total GST amount (CGST + SGST or IGST), 0 if absent.
   - special_discount: any overall bill-level / invoice-level cash/special/additional discount (positive number, 0 if none). Do NOT double-count line-item discounts here.
   - round_off: signed round-off amount printed on the bill (e.g., -0.45 or 0.30, 0 if none).
   - other_charges: total of any extra bill-level charges like freight/packing/delivery if printed (0 if none), and note them in warnings.
   - rate_includes_gst: true ONLY if the invoice's Rate column itself includes GST; false if Rate is pre-GST.
3. LINE ITEMS (extract EVERY single product row across all pages, in reading order):
   - hsn_code: HSN/SAC code printed for that row (digits only when clear, e.g. "8536", "9405", or "" if absent).
   - item_code: supplier SKU / product code / catalog code / model code if printed separately (or "" if absent).
   - barcode: barcode / EAN if printed (or "" if absent).
   - item_name: complete, clean product description / name (include brand, model, wattage, size, colour if printed; do not include serial numbers like "1.", "2.").
   - quantity: numeric billed quantity (do not confuse free/scheme qty unless billed).
   - unit: unit of measure such as NOS, PCS, MTR, BOX, SET, KG, or "".
   - price: PER-UNIT rate BEFORE discount and BEFORE GST. Never put the multi-qty line total or GST-inclusive Total Amount here!
   - discount_percent: percentage discount for this line (0 if none). If the bill prints a discount amount instead of %, also populate discount_amount.
   - discount_amount: line discount amount if printed (0 if none).
   - taxable_amount: line taxable value AFTER line discount and BEFORE GST (0 if not printed). Never put the post-GST Total Amount here!
   - gst_percent: TOTAL GST percentage for this item (if CGST 9% + SGST 9%, gst_percent MUST be 18; if IGST 18%, gst_percent is 18). If GST% is not shown per row, read it from the HSN/Tax summary table at the bottom.
   - cgst_percent, sgst_percent, igst_percent: individual tax rates if visible (0 otherwise).
   - gst_amount: total tax amount (CGST + SGST or IGST) in rupees for this row if printed (0 otherwise).
   - line_total: the final printed amount on the right-most column of this row (after discount, and after GST if the bill shows row totals with GST).
   - line_total_includes_gst: true if line_total includes GST, false if line_total is before GST (when GST is only added at the bottom of the bill).
   - rate_includes_gst: true if the printed unit rate for this row includes GST; false otherwise.
   - rate_is_after_discount: true if the printed unit rate already has the discount deducted; false otherwise.
   - mrp: printed MRP if present (0 otherwise).
   - confidence: number from 0 to 1 indicating how clearly readable this line is.
   - note: brief note only if something on this line is blurry, handwritten, or uncertain; otherwise "".
4. MULTI-PAGE BILLS:
   - Combine all items from all pages into one list without duplicating header rows, subtotal rows, brought-forward/carried-forward rows, or tax-summary rows.
5. NEVER invent items or numbers that are not on the bill. Return clean JSON matching the schema.`;

        const billScanModels = [...new Set([
            GEMINI_IMAGE_MODEL,
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
            "gemini-2.0-flash"
        ].filter(Boolean))];

        const requestBody = {
            contents: [{
                parts: [
                    { text: prompt },
                    ...preparedFiles.map(file => ({
                        inlineData: {
                            mimeType: file.mimeType,
                            data: file.data
                        }
                    }))
                ]
            }],
            generationConfig: {
                temperature: 0.05,
                maxOutputTokens: 32768,
                responseMimeType: "application/json",
                responseSchema: {
                    type: "OBJECT",
                    properties: {
                        invoice: {
                            type: "OBJECT",
                            properties: {
                                gst_number: { type: "STRING" },
                                supplier_name: { type: "STRING" },
                                supplier_address: { type: "STRING" },
                                invoice_number: { type: "STRING" },
                                invoice_date: { type: "STRING" },
                                invoice_amount: { type: "NUMBER" },
                                special_discount: { type: "NUMBER" },
                                round_off: { type: "NUMBER" },
                                other_charges: { type: "NUMBER" },
                                taxable_total: { type: "NUMBER" },
                                tax_total: { type: "NUMBER" },
                                rate_includes_gst: { type: "BOOLEAN" }
                            },
                            required: ["gst_number", "supplier_name", "supplier_address", "invoice_number", "invoice_date", "invoice_amount", "special_discount", "round_off"]
                        },
                        items: {
                            type: "ARRAY",
                            items: {
                                type: "OBJECT",
                                properties: {
                                    hsn_code: { type: "STRING" },
                                    item_code: { type: "STRING" },
                                    barcode: { type: "STRING" },
                                    item_name: { type: "STRING" },
                                    quantity: { type: "NUMBER" },
                                    unit: { type: "STRING" },
                                    price: { type: "NUMBER" },
                                    discount_percent: { type: "NUMBER" },
                                    discount_amount: { type: "NUMBER" },
                                    taxable_amount: { type: "NUMBER" },
                                    gst_percent: { type: "NUMBER" },
                                    cgst_percent: { type: "NUMBER" },
                                    sgst_percent: { type: "NUMBER" },
                                    igst_percent: { type: "NUMBER" },
                                    gst_amount: { type: "NUMBER" },
                                    line_total: { type: "NUMBER" },
                                    line_total_includes_gst: { type: "BOOLEAN" },
                                    mrp: { type: "NUMBER" },
                                    rate_includes_gst: { type: "BOOLEAN" },
                                    rate_is_after_discount: { type: "BOOLEAN" },
                                    confidence: { type: "NUMBER" },
                                    note: { type: "STRING" }
                                },
                                required: ["item_name", "quantity", "price", "discount_percent", "gst_percent", "confidence"]
                            }
                        },
                        warnings: {
                            type: "ARRAY",
                            items: { type: "STRING" }
                        }
                    },
                    required: ["invoice", "items", "warnings"]
                }
            }
        };

        let geminiRes;
        let modelUsed = billScanModels[0];
        let lastModelError;
        for (let i = 0; i < billScanModels.length; i++) {
            const model = billScanModels[i];
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
            try {
                geminiRes = await axios.post(
                    endpoint,
                    requestBody,
                    {
                        headers: {
                            "Content-Type": "application/json",
                            "x-goog-api-key": GEMINI_API_KEY
                        },
                        timeout: 120000,
                        maxBodyLength: Infinity,
                        __catalogModelFallbackAttempted: true
                    }
                );
                modelUsed = model;
                break;
            } catch (err) {
                lastModelError = err;
                const status = err.response?.status;
                if ((status === 404 || status === 429 || status === 503) && i < billScanModels.length - 1) {
                    console.warn(`Purchase bill scan failed on ${model} (${status}); retrying with ${billScanModels[i + 1]}.`);
                    continue;
                }
                throw err;
            }
        }
        if (!geminiRes) throw lastModelError || new Error("Purchase bill scan failed");

        const rawGeminiText = getGeminiText(geminiRes);
        const finishReason = geminiRes.data?.candidates?.[0]?.finishReason || "";
        const parsed = recoverTruncatedBillJson(rawGeminiText);
        if (finishReason === "MAX_TOKENS" && Array.isArray(parsed.warnings) && !parsed.warnings.some(w => /truncat/i.test(w))) {
            parsed.warnings.push("Bill was very long and hit AI output limit; please verify the last few rows.");
        }
        const rawInv = parsed.invoice || {};
        const warnings = Array.isArray(parsed.warnings)
            ? parsed.warnings.map(w => String(w || "").trim()).filter(Boolean).slice(0, 12)
            : [];

        const invoice = {
            gst_number: normalizePurchaseBillGstin(rawInv.gst_number),
            supplier_name: String(rawInv.supplier_name || "").trim().toUpperCase().slice(0, 200),
            supplier_address: String(rawInv.supplier_address || "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, 400),
            invoice_number: String(rawInv.invoice_number || "").trim().toUpperCase().slice(0, 80),
            invoice_date: normalizePurchaseBillDate(rawInv.invoice_date),
            invoice_amount: Number(toSafeNumber(rawInv.invoice_amount, 0).toFixed(2)),
            special_discount: Number(Math.max(0, toSafeNumber(rawInv.special_discount, 0)).toFixed(2)),
            round_off: Number(toSafeNumber(rawInv.round_off, 0).toFixed(2)),
            other_charges: Number(toSafeNumber(rawInv.other_charges, 0).toFixed(2)),
            taxable_total: Number(toSafeNumber(rawInv.taxable_total, 0).toFixed(2)),
            tax_total: Number(toSafeNumber(rawInv.tax_total, 0).toFixed(2)),
            rate_includes_gst: rawInv.rate_includes_gst === true
        };

        if (invoice.other_charges > 0) {
            warnings.push(`Bill includes extra charges (freight/packing/other) of ₹${invoice.other_charges.toFixed(2)}. Adjust Landing or Round Off if needed.`);
        }

        const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
        const items = reconcilePurchaseBillPricing(invoice, rawItems, warnings);

        res.json({
            invoice,
            items,
            warnings,
            pagesScanned: preparedFiles.length,
            model: modelUsed
        });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Purchase bill scan failed";
        console.error("Purchase bill scan error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message
        });
    }
});

async function sendAudio(to, mediaId) {
    return axios.post(
        `https://graph.facebook.com/v23.0/${PHONE_NUMBER_ID}/messages`,
        {
            messaging_product: "whatsapp",
            to,
            type: "audio",
            audio: { id: mediaId }
        },
        {
            headers: {
                Authorization: `Bearer ${WHATSAPP_TOKEN}`,
                "Content-Type": "application/json"
            }
        }
    );
}

app.post("/api/send-whatsapp-audio", async (req, res) => {
    let tempFile;

    try {
        const { mobile, audioBase64, mimeType } = req.body || {};
        if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
            return res.status(500).json({ error: "WhatsApp API is not configured on the server" });
        }
        if (!mobile || !audioBase64) {
            return res.status(400).json({ error: "Mobile number and audio are required" });
        }

        const to = formatNumber(mobile);
        if (!to) return res.status(400).json({ error: "Invalid mobile number" });

        const isMp3 = String(mimeType || "").includes("mpeg");
        tempFile = path.join(os.tmpdir(), `vajra-suggestion-${Date.now()}.${isMp3 ? "mp3" : "wav"}`);
        fs.writeFileSync(tempFile, Buffer.from(String(audioBase64).replace(/^data:audio\/\w+;base64,/, ""), "base64"));

        const mediaId = await uploadMedia(tempFile, {
            filename: path.basename(tempFile),
            contentType: isMp3 ? "audio/mpeg" : "audio/wav"
        });
        await sendAudio(to, mediaId);

        fs.unlinkSync(tempFile);
        res.json({ success: true });
    } catch (err) {
        console.error("WhatsApp audio error:", err.response?.data || err.message);
        if (tempFile && fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
        res.status(500).json({
            error: err.response?.data?.error?.message || err.message || "WhatsApp audio send failed"
        });
    }
});

app.post("/api/ai-catalog-page", async (req, res) => {
    try {
        const { pageImageBase64, mimeType, brand, pageNumber, candidates, documentContext } = req.body || {};

        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!pageImageBase64 || !Array.isArray(candidates) || !candidates.length) {
            return res.status(400).json({ error: "Page image and candidate products are required" });
        }

        const safeCandidates = candidates.slice(0, 120).map(item => ({
            item_code: String(item.item_code || "").slice(0, 100),
            item_name: String(item.item_name || "").slice(0, 240),
            description: String(item.description || "").slice(0, 700)
        })).filter(item => item.item_code);

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_IMAGE_MODEL)}:generateContent`;
        const prompt = `You are a precise electrical-product catalogue vision system.

Analyze catalogue page ${Number(pageNumber) || 1} for brand ${String(brand || "unknown")}.
Match visible SELLABLE PRODUCT IMAGES to exactly one item from the supplied stock candidate list.

FULL-CATALOGUE CONTEXT (already analyzed before this page):
${String(documentContext || "No additional layout context supplied").slice(0, 5000)}

Rules:
1. Use product name, model, series, colour, shape, ampere, watts, voltage and type as the primary evidence.
2. Manufacturer catalogue codes and internal stock codes may be different. Never require the codes to match.
3. Exclude lifestyle/interior photos, people, buildings, logos, icons, QR codes, diagrams without a sellable product, decorative backgrounds and unrelated illustrations.
4. Return a detection only when the visible product and nearby catalogue text support one candidate with confidence of at least 0.65.
5. The box_2d must tightly surround only the product photograph/render, not its surrounding text or the whole page.
6. box_2d uses normalized 0-1000 coordinates in this order: [ymin, xmin, ymax, xmax].
7. item_code must be copied exactly from the candidate list. Do not invent products.
8. If no candidate is reliable, return an empty array.
9. Colour and module/size are HARD constraints. Never match RED to rose gold, gold, brown or another colour. Never match 1M to 2M, 16M or 18M. Omit the detection when either attribute conflicts.
10. observed_colour and observed_module_size must describe only what the catalogue visibly says, never values copied from the stock candidate.
11. The crop box must contain only the product render/photo. Exclude captions, colour swatches, catalogue codes, prices, tables and surrounding labels.
12. Assess the usable source image itself. image_quality_score is 0-1 based on sharpness, resolution, clean isolation and lack of text overlap. Explain blur, tiny size, pixelation or obstruction in quality_issue; otherwise return an empty string.

STOCK CANDIDATES:
${JSON.stringify(safeCandidates)}`;

        const geminiRes = await axios.post(
            endpoint,
            {
                contents: [{
                    parts: [
                        { text: prompt },
                        {
                            inlineData: {
                                mimeType: mimeType || "image/jpeg",
                                data: pageImageBase64
                            }
                        }
                    ]
                }],
                generationConfig: {
                    temperature: 0.1,
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: "ARRAY",
                        items: {
                            type: "OBJECT",
                            properties: {
                                item_code: { type: "STRING" },
                                confidence: { type: "NUMBER" },
                                reason: { type: "STRING" },
                                observed_colour: { type: "STRING" },
                                observed_module_size: { type: "STRING" },
                                image_quality_score: { type: "NUMBER" },
                                quality_issue: { type: "STRING" },
                                box_2d: {
                                    type: "ARRAY",
                                    items: { type: "NUMBER" }
                                }
                            },
                            required: ["item_code", "confidence", "reason", "observed_colour", "observed_module_size", "image_quality_score", "quality_issue", "box_2d"]
                        }
                    }
                }
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY
                },
                timeout: 120000
            }
        );

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const rawText = parts.map(part => part.text || "").join("").trim();
        const parsed = JSON.parse(rawText || "[]");
        const allowedCodes = new Set(safeCandidates.map(item => item.item_code));
        const candidatesByCode = new Map(safeCandidates.map(item => [item.item_code, item]));
        const detections = (Array.isArray(parsed) ? parsed : [])
            .filter(row => allowedCodes.has(String(row.item_code || "")))
            .filter(row => hasCompatibleCatalogueEvidence(row, candidatesByCode.get(String(row.item_code || "")) || {}))
            .map(row => ({
                item_code: String(row.item_code),
                confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0)),
                reason: String(row.reason || "").slice(0, 300),
                observed_colour: String(row.observed_colour || "").slice(0, 80),
                observed_module_size: String(row.observed_module_size || "").slice(0, 80),
                image_quality_score: Math.max(0, Math.min(1, Number(row.image_quality_score) || 0)),
                quality_issue: String(row.quality_issue || "").slice(0, 300),
                box_2d: Array.isArray(row.box_2d) ? row.box_2d.slice(0, 4).map(Number) : []
            }))
            .filter(row => row.confidence >= 0.65 && row.box_2d.length === 4 && row.box_2d.every(Number.isFinite));

        res.json({ detections, model: GEMINI_IMAGE_MODEL });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "AI catalogue analysis failed";
        const retryMatch = String(message).match(/retry\s+in\s+([\d.]+)s/i);
        const retryAfterHeader = Number(err.response?.headers?.["retry-after"]);
        const retryAfterSeconds = retryMatch
            ? Math.ceil(Number(retryMatch[1]) || 0)
            : (Number.isFinite(retryAfterHeader) ? Math.ceil(retryAfterHeader) : (status === 503 ? 15 : 0));
        console.error("AI catalogue error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message,
            retryAfterSeconds
        });
    }
});

app.post("/api/ai-catalog-document", async (req, res) => {
    try {
        const { pdfBase64, mimeType, brand, candidates } = req.body || {};

        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!pdfBase64 || !Array.isArray(candidates) || !candidates.length) {
            return res.status(400).json({ error: "Complete PDF and loaded stock candidates are required" });
        }

        const safeCandidates = candidates.slice(0, 250).map(item => ({
            item_code: String(item.item_code || "").slice(0, 100),
            item_name: String(item.item_name || "").slice(0, 240),
            description: String(item.description || "").slice(0, 800)
        })).filter(item => item.item_code);
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_IMAGE_MODEL)}:generateContent`;
        const prompt = `You are a document-level electrical-product catalogue matching system.

Read the COMPLETE attached PDF before deciding any match. The selected brand/model filter is: ${String(brand || "unknown")}.

The catalogue may use layouts where:
- product descriptions and catalogue codes are on one side while matching product images are on the other side;
- one page contains descriptions and another page contains corresponding images;
- image labels use manufacturer product codes that differ from our internal item codes;
- alignment, rows, columns, headings, arrows, shared model/series names, colours and specifications establish the relationship.

For every supplied stock candidate, find its correct catalogue product image only when the full-document evidence is reliable.
First explain the catalogue layout and list every page relevant to the selected brand/model or supplied candidates. Always return this layout analysis even when no direct product match is confident. Page-level vision will use your analysis afterward for precise crops.
Also summarize the catalogue product family's visual design language: geometry, materials, finish, proportions, camera angle, lighting and background. This will guide review-only image generation for stock items whose exact image is absent.

Matching priority:
1. Product/series/model name and full description.
2. Colour, shape, type, ampere, watts, voltage and other specifications.
3. Manufacturer code relationships learned from the PDF layout.
4. Internal item_code is only an output identifier. Never require it to equal the catalogue code.

Image rules:
- Exclude lifestyle/interior photos, people, logos, icons, QR codes, backgrounds and unrelated illustrations.
- Return the 1-based PDF page containing the chosen product image.
- box_2d must tightly surround only that product image on its page, using normalized 0-1000 coordinates [ymin, xmin, ymax, xmax].
- item_code must be copied exactly from STOCK CANDIDATES.
- Return only confidence >= 0.65. If uncertain, omit that item.
- At most one best image per stock item.
- Colour and module/size are HARD constraints. RED is not rose gold, gold, brown or any other colour. 1M, 2M, 16M and 18M are different products and must never be interchanged.
- observed_colour and observed_module_size must come from visible catalogue evidence, not from the stock candidate. Omit a match if either value conflicts or cannot be established reliably.
- box_2d must contain only the product photo/render, excluding captions, swatches, tables, codes, prices and labels.
- Assess image_quality_score from 0-1 for sharpness, usable resolution, clean isolation and lack of text overlap. State any blur, pixelation, tiny source size or obstruction in quality_issue.

STOCK CANDIDATES:
${JSON.stringify(safeCandidates)}`;

        const geminiRes = await axios.post(
            endpoint,
            {
                contents: [{
                    parts: [
                        { text: prompt },
                        {
                            inlineData: {
                                mimeType: mimeType || "application/pdf",
                                data: pdfBase64
                            }
                        }
                    ]
                }],
                generationConfig: {
                    temperature: 0.1,
                    maxOutputTokens: 32768,
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: "OBJECT",
                        properties: {
                            layout_summary: { type: "STRING" },
                            code_image_relationship: { type: "STRING" },
                            visual_style_summary: { type: "STRING" },
                            relevant_pages: { type: "ARRAY", items: { type: "INTEGER" } },
                            detections: {
                                type: "ARRAY",
                                items: {
                                    type: "OBJECT",
                                    properties: {
                                        item_code: { type: "STRING" },
                                        confidence: { type: "NUMBER" },
                                        reason: { type: "STRING" },
                                        observed_colour: { type: "STRING" },
                                        observed_module_size: { type: "STRING" },
                                        image_quality_score: { type: "NUMBER" },
                                        quality_issue: { type: "STRING" },
                                        catalogue_code: { type: "STRING" },
                                        image_page: { type: "INTEGER" },
                                        box_2d: { type: "ARRAY", items: { type: "NUMBER" } }
                                    },
                                    required: ["item_code", "confidence", "reason", "observed_colour", "observed_module_size", "image_quality_score", "quality_issue", "image_page", "box_2d"]
                                }
                            }
                        },
                        required: ["layout_summary", "code_image_relationship", "visual_style_summary", "relevant_pages", "detections"]
                    }
                }
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY
                },
                timeout: 300000,
                maxBodyLength: Infinity
            }
        );

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const rawText = parts.map(part => part.text || "").join("").trim();
        const parsed = JSON.parse(rawText || "{}");
        const allowedCodes = new Set(safeCandidates.map(item => item.item_code));
        const candidatesByCode = new Map(safeCandidates.map(item => [item.item_code, item]));
        const detections = (Array.isArray(parsed.detections) ? parsed.detections : [])
            .filter(row => allowedCodes.has(String(row.item_code || "")))
            .filter(row => hasCompatibleCatalogueEvidence(row, candidatesByCode.get(String(row.item_code || "")) || {}))
            .map(row => ({
                item_code: String(row.item_code),
                confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0)),
                reason: String(row.reason || "").slice(0, 500),
                observed_colour: String(row.observed_colour || "").slice(0, 80),
                observed_module_size: String(row.observed_module_size || "").slice(0, 80),
                image_quality_score: Math.max(0, Math.min(1, Number(row.image_quality_score) || 0)),
                quality_issue: String(row.quality_issue || "").slice(0, 300),
                catalogue_code: String(row.catalogue_code || "").slice(0, 120),
                image_page: Math.max(1, Number(row.image_page) || 1),
                box_2d: Array.isArray(row.box_2d) ? row.box_2d.slice(0, 4).map(Number) : []
            }))
            .filter(row => row.confidence >= 0.65 && row.box_2d.length === 4 && row.box_2d.every(Number.isFinite));

        res.json({
            detections,
            documentAnalysis: {
                layout_summary: String(parsed.layout_summary || "").slice(0, 4000),
                code_image_relationship: String(parsed.code_image_relationship || "").slice(0, 3000),
                visual_style_summary: String(parsed.visual_style_summary || "").slice(0, 3000),
                relevant_pages: Array.isArray(parsed.relevant_pages)
                    ? [...new Set(parsed.relevant_pages.map(Number).filter(Number.isFinite))].slice(0, 100)
                    : []
            },
            model: GEMINI_IMAGE_MODEL,
            analyzedAs: "complete_pdf"
        });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Full PDF AI analysis failed";
        const retryMatch = String(message).match(/retry\s+in\s+([\d.]+)s/i);
        const retryAfterHeader = Number(err.response?.headers?.["retry-after"]);
        const retryAfterSeconds = retryMatch
            ? Math.ceil(Number(retryMatch[1]) || 0)
            : (Number.isFinite(retryAfterHeader) ? Math.ceil(retryAfterHeader) : (status === 503 ? 15 : 0));
        console.error("Full PDF AI catalogue error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message,
            retryAfterSeconds
        });
    }
});

app.post("/api/ai-catalog-verify", async (req, res) => {
    try {
        const { imageBase64, mimeType, brand, item, catalogueContext, initialConfidence } = req.body || {};
        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!imageBase64 || !item?.item_code || !item?.item_name) {
            return res.status(400).json({ error: "A cropped image and stock item are required" });
        }

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_CATALOG_VERIFY_MODEL)}:generateContent`;
        const imagePart = {
            inlineData: {
                mimeType: String(mimeType || "image/jpeg"),
                data: String(imageBase64)
            }
        };

        // Pass one deliberately hides the expected stock item to reduce confirmation bias.
        const visualPrompt = `Independently inspect this cropped electrical-product catalogue image. You are not told which stock item it is expected to represent.

Return JSON only with these keys:
product_type, visible_brand, visible_model_or_code, colour, module_size, specifications, visible_text, single_product, crop_clean, quality_score, problems.

Rules:
- Describe only visible evidence. Never guess unreadable text or hidden specifications.
- single_product is true only when exactly one sellable product is shown.
- crop_clean is false if captions, tables, prices, unrelated products, large borders, clipped product parts, or catalogue layout remain.
- quality_score is 0-1 based on sharpness, resolution, isolation, and completeness.
- specifications and problems must be arrays of short strings.`;

        const visualRes = await axios.post(endpoint, {
            contents: [{ parts: [{ text: visualPrompt }, imagePart] }],
            generationConfig: {
                temperature: 0,
                responseMimeType: "application/json",
                responseSchema: {
                    type: "OBJECT",
                    properties: {
                        product_type: { type: "STRING" },
                        visible_brand: { type: "STRING" },
                        visible_model_or_code: { type: "STRING" },
                        colour: { type: "STRING" },
                        module_size: { type: "STRING" },
                        specifications: { type: "ARRAY", items: { type: "STRING" } },
                        visible_text: { type: "ARRAY", items: { type: "STRING" } },
                        single_product: { type: "BOOLEAN" },
                        crop_clean: { type: "BOOLEAN" },
                        quality_score: { type: "NUMBER" },
                        problems: { type: "ARRAY", items: { type: "STRING" } }
                    },
                    required: ["product_type", "colour", "module_size", "specifications", "visible_text", "single_product", "crop_clean", "quality_score", "problems"]
                }
            }
        }, {
            headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
            timeout: 120000,
            maxBodyLength: Infinity
        });

        const visual = parseModelJson(getGeminiText(visualRes), {});
        const safeItem = {
            item_code: String(item.item_code).slice(0, 100),
            item_name: String(item.item_name).slice(0, 240),
            description: String(item.description || "").slice(0, 1200)
        };
        const verificationPrompt = `Verify whether the attached product image correctly represents this claimed stock item.

CLAIMED BRAND: ${String(brand || "unknown").slice(0, 120)}
CLAIMED ITEM: ${JSON.stringify(safeItem)}
BLIND VISUAL OBSERVATION: ${JSON.stringify(visual)}
CATALOGUE CONTEXT: ${String(catalogueContext || "").slice(0, 4000)}
FIRST-PASS CATALOGUE CONFIDENCE: ${Math.max(0, Math.min(1, Number(initialConfidence) || 0))}

Use Google Search to look for reliable current evidence, prioritizing the manufacturer's official website/catalogue, then authorized distributors. General marketplace listings alone are weak evidence. Compare product type, series/model/code, colour, module count or size, shape, wattage, ampere, voltage, and other available specifications.

Return one JSON object only:
{
  "verdict": "exact_match|likely_match|uncertain|mismatch",
  "confidence": 0.0,
  "web_supported": false,
  "official_source_found": false,
  "hard_conflicts": [],
  "matched_attributes": [],
  "reason": "short evidence-based explanation"
}

Use exact_match only when the visible product and reliable web evidence support the claimed variant with no hard conflict. A colour, module-size, product-type, or explicit model/specification conflict requires mismatch. If the precise variant cannot be established online, use likely_match or uncertain; never invent evidence.`;

        let grounded;
        try {
            grounded = await axios.post(endpoint, {
                contents: [{ parts: [{ text: verificationPrompt }, imagePart] }],
                tools: [{ google_search: {} }],
                generationConfig: { temperature: 0.05 }
            }, {
                headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
                timeout: 180000,
                maxBodyLength: Infinity
            });
        } catch (groundingError) {
            console.warn("Grounded catalogue verification unavailable:", groundingError.response?.data || groundingError.message);
            return res.json({
                verdict: "uncertain",
                confidence: 0,
                verified: false,
                autoApprove: false,
                webSupported: false,
                officialSourceFound: false,
                hardConflicts: [],
                matchedAttributes: [],
                reason: "Independent visual inspection completed, but grounded internet verification was unavailable.",
                visual,
                sources: [],
                model: GEMINI_CATALOG_VERIFY_MODEL
            });
        }

        const result = parseModelJson(getGeminiText(grounded), {});
        const sources = getGroundingSources(grounded);
        const verdict = ["exact_match", "likely_match", "uncertain", "mismatch"].includes(result.verdict)
            ? result.verdict
            : "uncertain";
        const confidence = Math.max(0, Math.min(1, Number(result.confidence) || 0));
        const hardConflicts = Array.isArray(result.hard_conflicts) ? result.hard_conflicts.map(String).slice(0, 12) : [];
        const matchedAttributes = Array.isArray(result.matched_attributes) ? result.matched_attributes.map(String).slice(0, 16) : [];
        const cropValid = visual.single_product === true
            && visual.crop_clean === true
            && Number(visual.quality_score) >= 0.65;
        const webSupported = result.web_supported === true && sources.length > 0;
        const officialSourceFound = result.official_source_found === true && sources.length > 0;
        const verified = verdict === "exact_match"
            && confidence >= 0.85
            && webSupported
            && cropValid
            && hardConflicts.length === 0;
        const autoApprove = verified
            && officialSourceFound
            && confidence >= 0.92
            && Number(initialConfidence) >= 0.9
            && Number(visual.quality_score) >= 0.75;

        res.json({
            verdict,
            confidence,
            verified,
            autoApprove,
            webSupported,
            officialSourceFound,
            hardConflicts,
            matchedAttributes,
            reason: String(result.reason || "No verification explanation returned.").slice(0, 1000),
            visual,
            sources,
            model: GEMINI_CATALOG_VERIFY_MODEL
        });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Catalogue image verification failed";
        console.error("Catalogue verification error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message,
            retryAfterSeconds: status === 503 ? 15 : 0
        });
    }
});

app.post("/api/ai-catalog-generate", async (req, res) => {
    try {
        const { brand, item, documentAnalysis, referenceImages } = req.body || {};
        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!item?.item_code || !item?.item_name) {
            return res.status(400).json({ error: "A valid unmatched stock item is required" });
        }

        const references = (Array.isArray(referenceImages) ? referenceImages : [])
            .slice(0, 3)
            .filter(image => image?.data)
            .map(image => ({
                inlineData: {
                    mimeType: String(image.mimeType || "image/jpeg"),
                    data: String(image.data)
                }
            }));
        if (!references.length) {
            return res.status(400).json({ error: "Catalogue reference pages are required for generation" });
        }

        const safeItem = {
            item_code: String(item.item_code).slice(0, 100),
            item_name: String(item.item_name).slice(0, 240),
            description: String(item.description || "").slice(0, 1200)
        };
        const analysis = {
            layout_summary: String(documentAnalysis?.layout_summary || "").slice(0, 3000),
            visual_style_summary: String(documentAnalysis?.visual_style_summary || "").slice(0, 3000)
        };
        const prompt = `Create one clean, photorealistic e-commerce product image for this exact stock item:
BRAND/FAMILY: ${String(brand || "unknown").slice(0, 120)}
ITEM: ${JSON.stringify(safeItem)}

The attached images are reference pages from a catalogue that was studied in full. Use them only to understand the product family's physical design language. Full-document analysis:
${JSON.stringify(analysis)}

Requirements:
- Depict the exact product type, colour, module count/size and specifications stated in ITEM. These are hard constraints.
- Use the catalogue family's geometry, materials and finish without copying page text, tables or layout.
- Show one isolated product, centered, front three-quarter or catalogue-consistent angle, on a pure white background with soft studio lighting.
- No packaging, hands, room scene, captions, prices, borders, watermarks or extra accessories.
- Do not invent or render logos, brand names, model numbers or readable text.
- If a visual detail is unspecified, choose the simplest physically plausible detail consistent with the reference family.
- Return the image, not an explanation.`;

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_IMAGE_GENERATION_MODEL)}:generateContent`;
        const geminiRes = await axios.post(
            endpoint,
            {
                contents: [{ parts: [{ text: prompt }, ...references] }],
                generationConfig: {
                    responseModalities: ["TEXT", "IMAGE"],
                    imageConfig: { aspectRatio: "1:1" }
                }
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY
                },
                timeout: 300000,
                maxBodyLength: Infinity
            }
        );

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const imagePart = parts.find(part => part.inlineData?.data && String(part.inlineData?.mimeType || "").startsWith("image/"));
        if (!imagePart) throw new Error("Image model returned no image");
        res.json({
            imageBase64: imagePart.inlineData.data,
            mimeType: imagePart.inlineData.mimeType || "image/png",
            model: GEMINI_IMAGE_GENERATION_MODEL,
            generated: true
        });
    } catch (err) {
        const status = err.response?.status;
        const apiMessage = err.response?.data?.error?.message;
        const message = apiMessage || err.message || "Catalogue-style image generation failed";
        const retryMatch = String(message).match(/retry\s+in\s+([\d.]+)s/i);
        const retryAfterHeader = Number(err.response?.headers?.["retry-after"]);
        const retryAfterSeconds = retryMatch
            ? Math.ceil(Number(retryMatch[1]) || 0)
            : (Number.isFinite(retryAfterHeader) ? Math.ceil(retryAfterHeader) : (status === 503 ? 15 : 0));
        const quotaUnavailable = status === 429 && /(?:limit\s*:\s*0|limit\s+0|free[_\s-]*tier[^\n]*limit\s*:\s*0)/i.test(String(message));
        console.error("Catalogue image generation error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: quotaUnavailable
                ? `Gemini image generation quota is unavailable for ${GEMINI_IMAGE_GENERATION_MODEL} (limit 0). Enable billing or assign quota, then resume.`
                : (status ? `Gemini ${status}: ${message}` : message),
            retryAfterSeconds,
            quotaUnavailable,
            model: GEMINI_IMAGE_GENERATION_MODEL
        });
    }
});

app.post("/api/ai-bulk-image-edit", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;

    try {
        const { itemCode, prompt, imageBase64, mimeType } = req.body || {};
        if (!GEMINI_API_KEY) {
            return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
        }
        if (!itemCode || !imageBase64 || !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
            return res.status(400).json({ error: "A valid item code and JPEG, PNG, or WebP image are required" });
        }
        if (String(imageBase64).length > 35_000_000) {
            return res.status(413).json({ error: "Image is too large after compression" });
        }

        const editPrompt = [
            `Edit the supplied product photo for stock item ${String(itemCode).slice(0, 100)}.`,
            String(prompt || "Improve the lighting and background for a clean product catalogue photo.").slice(0, 2000),
            "Keep the product itself faithful to the supplied photo. Do not add readable text, logos, watermarks, extra products, or accessories. Return only the edited image."
        ].join("\n\n");
        let discoveredImageModels = [];
        try {
            const modelsRes = await axios.get("https://generativelanguage.googleapis.com/v1beta/models", {
                headers: { "x-goog-api-key": GEMINI_API_KEY },
                params: { pageSize: 1000 },
                timeout: 30000
            });
            discoveredImageModels = (modelsRes.data?.models || [])
                .filter(model =>
                    (model.supportedGenerationMethods || []).includes("generateContent")
                    && /(image|banana)/i.test(`${model.name} ${model.displayName || ""}`)
                )
                .map(model => String(model.name).replace(/^models\//, ""));
        } catch (error) {
            console.warn("Could not list Gemini image models:", error.response?.data?.error?.message || error.message);
        }

        const configuredModels = [
            process.env.GEMINI_IMAGE_GENERATION_MODEL || "",
            GEMINI_IMAGE_GENERATION_MODEL,
            process.env.GEMINI_IMAGE_GENERATION_FALLBACK_MODEL || "",
            "gemini-3-flash-image",
            "gemini-3.1-flash-image",
            "gemini-3-pro-image-preview",
            "gemini-2.5-flash-image",
            "gemini-2.5-flash-image-preview"
        ].filter(Boolean);
        const imageGenerationModels = [...new Set([
            ...discoveredImageModels,
            ...configuredModels
        ])].filter(model => !/gemini.*(?:embed|tts|text|vision)/i.test(model));

        let geminiRes;
        let modelUsed;
        let lastError;
        for (const model of imageGenerationModels) {
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
            try {
                geminiRes = await axios.post(endpoint, {
                    contents: [{ parts: [
                        { text: editPrompt },
                        { inlineData: { mimeType, data: String(imageBase64) } }
                    ] }],
                    generationConfig: {
                        responseModalities: ["TEXT", "IMAGE"],
                        imageConfig: { aspectRatio: "1:1" }
                    }
                }, {
                    headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
                    timeout: 300000,
                    maxBodyLength: Infinity
                });
                modelUsed = model;
                break;
            } catch (error) {
                lastError = error;
                const status = error.response?.status;
                const fallbackModel = imageGenerationModels[imageGenerationModels.indexOf(model) + 1];
                if ((status === 429 || status === 404 || status === 400) && fallbackModel) {
                    console.warn(`Gemini image edit failed on ${model}; trying ${fallbackModel}.`);
                    continue;
                }
                throw error;
            }
        }
        if (!geminiRes) throw lastError || new Error("Gemini image editing models returned no response");

        const parts = geminiRes.data?.candidates?.[0]?.content?.parts || [];
        const imagePart = parts.find(part => part.inlineData?.data && String(part.inlineData?.mimeType || "").startsWith("image/"));
        if (!imagePart) throw new Error("Gemini returned no edited image");
        res.json({
            imageBase64: imagePart.inlineData.data,
            mimeType: imagePart.inlineData.mimeType || "image/png",
            model: modelUsed
        });
    } catch (err) {
        const status = err.response?.status;
        const message = err.response?.data?.error?.message || err.message || "Image editing failed";
        console.error("Bulk product image edit error:", err.response?.data || err.message);
        res.status(status === 429 || status === 503 ? status : 500).json({
            error: status ? `Gemini ${status}: ${message}` : message
        });
    }
});

app.post("/api/old-report/meta", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    try {
        const mode = ["sales", "purchase", "sales_order"].includes(req.body?.mode) ? req.body.mode : "sales";
        const r = await db.query("SELECT public.get_old_report_meta($1) AS meta", [mode]);
        res.json({ ok: true, meta: r.rows[0]?.meta || {} });
    } catch (err) {
        console.error("Old report meta error:", err.message);
        res.status(500).json({ error: err.message || "Failed to load archive metadata" });
    }
});

app.post("/api/old-report/list", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    try {
        const body = req.body || {};
        const mode = ["sales", "purchase", "sales_order"].includes(body.mode) ? body.mode : "sales";
        const cfgMap = {
            sales: {
                table: "public.old_sales",
                itemTable: "public.old_sale_items",
                fk: "old_sale_id",
                dateCol: "bill_date",
                numCols: ["bill_no"],
                partyCol: "customer_name",
                mobileCol: "customer_mobile",
                amountCol: "bill_total",
                billerCol: "biller",
                hasSeries: true
            },
            purchase: {
                table: "public.old_purchases",
                itemTable: "public.old_purchase_items",
                fk: "old_purchase_id",
                dateCol: "bill_date",
                numCols: ["invoice_no", "purchase_bill_no"],
                partyCol: "supplier_name",
                mobileCol: "supplier_mobile",
                amountCol: "invoice_total",
                billerCol: "entered_by",
                hasSeries: false
            },
            sales_order: {
                table: "public.old_sales_orders",
                itemTable: "public.old_sales_order_items",
                fk: "old_sales_order_id",
                dateCol: "order_date",
                numCols: ["order_no"],
                partyCol: "customer_name",
                mobileCol: "customer_mobile",
                amountCol: "order_total",
                billerCol: "entered_by",
                hasSeries: true
            }
        };
        const cfg = cfgMap[mode];
        const where = [];
        const params = [];
        const add = (val) => { params.push(val); return `$${params.length}`; };

        if (body.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(body.fromDate)) {
            where.push(`h.${cfg.dateCol} >= ${add(body.fromDate)}::date`);
        }
        if (body.toDate && /^\d{4}-\d{2}-\d{2}$/.test(body.toDate)) {
            where.push(`h.${cfg.dateCol} <= ${add(body.toDate)}::date`);
        }
        if (cfg.hasSeries && body.series) {
            where.push(`h.series_code = ${add(String(body.series).trim())}`);
        }
        if (body.source) {
            where.push(`h.source = ${add(String(body.source).trim())}`);
        }
        if (body.customer) {
            where.push(`h.${cfg.partyCol} ILIKE ${add(`%${String(body.customer).trim()}%`)}`);
        }
        if (body.mobile) {
            where.push(`h.${cfg.mobileCol} ILIKE ${add(`%${String(body.mobile).trim()}%`)}`);
        }
        if (body.gst) {
            where.push(`h.gst_number ILIKE ${add(`%${String(body.gst).trim()}%`)}`);
        }
        if (body.biller) {
            where.push(`h.${cfg.billerCol} ILIKE ${add(`%${String(body.biller).trim()}%`)}`);
        }
        if (body.billNo) {
            const p = add(`%${String(body.billNo).trim()}%`);
            where.push(`(${cfg.numCols.map(c => `h.${c} ILIKE ${p}`).join(" OR ")})`);
        }
        if (body.amountFrom !== "" && body.amountFrom !== null && body.amountFrom !== undefined && !Number.isNaN(Number(body.amountFrom))) {
            where.push(`h.${cfg.amountCol} >= ${add(Number(body.amountFrom))}`);
        }
        if (body.amountTo !== "" && body.amountTo !== null && body.amountTo !== undefined && !Number.isNaN(Number(body.amountTo))) {
            where.push(`h.${cfg.amountCol} <= ${add(Number(body.amountTo))}`);
        }
        if (body.item) {
            const p = add(`%${String(body.item).trim()}%`);
            where.push(`EXISTS (SELECT 1 FROM ${cfg.itemTable} it WHERE it.${cfg.fk} = h.id AND (it.item_name ILIKE ${p} OR it.item_code ILIKE ${p}))`);
        }

        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const pageSize = Math.min(1000, Math.max(10, Number(body.pageSize) || 100));
        const page = Math.max(1, Number(body.page) || 1);
        const offset = (page - 1) * pageSize;

        const countRes = await db.query(`SELECT count(*)::int AS cnt FROM ${cfg.table} h ${whereSql}`, params);
        const totalCount = countRes.rows[0]?.cnt || 0;

        const dataParams = [...params, pageSize, offset];
        const rowsRes = await db.query(
            `SELECT h.*, to_char(h.${cfg.dateCol}, 'YYYY-MM-DD') AS _fmt_date
             FROM ${cfg.table} h
             ${whereSql}
             ORDER BY h.${cfg.dateCol} DESC, h.id DESC
             LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
            dataParams
        );
        const rows = rowsRes.rows.map(r => {
            r[cfg.dateCol] = r._fmt_date || String(r[cfg.dateCol] || "").slice(0, 10);
            if (r.invoice_date) r.invoice_date = String(r.invoice_date instanceof Date ? r.invoice_date.toISOString().slice(0, 10) : r.invoice_date).slice(0, 10);
            delete r._fmt_date;
            return r;
        });
        res.json({ ok: true, rows, count: totalCount });
    } catch (err) {
        console.error("Old report list error:", err.message);
        res.status(500).json({ error: err.message || "Failed to load archive records" });
    }
});

app.post("/api/old-report/items", async (req, res) => {
    const user = await requireNeonUser(req, res);
    if (!user) return;
    try {
        const mode = ["sales", "purchase", "sales_order"].includes(req.body?.mode) ? req.body.mode : "sales";
        const id = Number(req.body?.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: "Valid record ID is required" });
        }
        const map = {
            sales: { table: "public.old_sale_items", fk: "old_sale_id" },
            purchase: { table: "public.old_purchase_items", fk: "old_purchase_id" },
            sales_order: { table: "public.old_sales_order_items", fk: "old_sales_order_id" }
        };
        const cfg = map[mode];
        const r = await db.query(`SELECT * FROM ${cfg.table} WHERE ${cfg.fk} = $1 ORDER BY id ASC`, [id]);
        res.json({ ok: true, items: r.rows });
    } catch (err) {
        console.error("Old report items error:", err.message);
        res.status(500).json({ error: err.message || "Failed to load archive item rows" });
    }
});

app.listen(PORT, () => console.log("Server running on port " + PORT));
