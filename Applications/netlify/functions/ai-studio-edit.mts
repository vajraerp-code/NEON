import type { Config, Context } from '@netlify/functions';
import { GoogleGenAI } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const NEON_AUTH_JWKS_URL =
  process.env.NEON_AUTH_JWKS_URL ||
  'https://ep-wandering-shape-b3m1t5am.neonauth.c-4.ap-southeast-1.aws.neon.tech/neondb/auth/.well-known/jwks.json';
const neonJwks = createRemoteJWKSet(new URL(NEON_AUTH_JWKS_URL));

type StudioPreset = 'auto_smart' | 'pure_white' | 'luxury_interior' | 'studio_pedestal' | 'glow_showcase';

interface EditRequestBody {
  imageBase64?: string;
  mimeType?: string;
  itemName?: string;
  itemCode?: string;
  brand?: string;
  department?: string;
  preset?: StudioPreset;
  customPrompt?: string;
}

const PRESET_DIRECTIONS: Record<StudioPreset, string> = {
  auto_smart:
    'Intelligently analyze what this exact product is and place it in the single most flattering, realistic, magazine-grade e-commerce setting where it naturally belongs: ' +
    'ceiling chandeliers/pendants/fans mounted cleanly on a luxurious minimalist modern ceiling with soft architectural depth; ' +
    'wall lamps/sconces/mirror lights mounted on an upscale textured neutral plaster or architectural wall; ' +
    'modular switches/sockets/regulators mounted flush on a crisp designer matte wall; ' +
    'table/floor lamps placed on a refined minimalist console; ' +
    'plumbing faucets/mixers/bath fittings mounted on a luxury travertine stone vanity; ' +
    'interlock tiles/pavers arranged cleanly in bright architectural daylight; ' +
    'cables/MCBs/drivers/bulbs/accessories photographed on a pristine bright commercial studio sweep with a natural soft contact shadow. ' +
    'Make it look like an authentic flagship online store hero photo.',
  pure_white:
    'Place the exact product cleanly centered on a pure seamless #FFFFFF white e-commerce studio sweep background (Amazon / Flipkart flagship catalog standard). ' +
    'Add a realistic, soft natural contact shadow beneath or behind the product, crisp balanced studio key lighting, clean sharp edges, zero dust, zero clutter, 1:1 square framing with balanced margins.',
  luxury_interior:
    'Place the exact product naturally installed or displayed in a high-end modern luxury architectural interior showroom (warm neutral tones, refined plaster/stone/wood finishes, subtle soft bokeh background). ' +
    'Lighting must be editorial, warm, realistic, and keep the product unmistakably the sharp hero focal point.',
  studio_pedestal:
    'Present the exact product on a clean, minimalist matte light-stone / travertine architectural pedestal against a soft warm-grey studio backdrop with gentle directional natural daylight and subtle soft shadows.',
  glow_showcase:
    'Present this lighting product illuminated with a realistic, warm-white inviting glow (3000K-3500K) installed in an upscale contemporary architectural interior during soft evening ambience. ' +
    'Keep the fixture body, color, finish, and every detail sharp, true to life, and completely faithful to the input photo.',
};

async function verifyNeonToken(authHeader: string | null): Promise<boolean> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, neonJwks);
    return Boolean(payload?.sub);
  } catch {
    return false;
  }
}

function buildStudioPrompt(body: EditRequestBody): string {
  const preset: StudioPreset = body.preset && PRESET_DIRECTIONS[body.preset] ? body.preset : 'auto_smart';
  const itemMeta = [
    body.itemName ? `Product Name: ${body.itemName}` : '',
    body.brand ? `Brand: ${body.brand}` : '',
    body.department && body.department !== 'ALL' ? `Department: ${body.department}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const parts = [
    'You are an elite commercial e-commerce product photographer and retoucher for VAJRA Lights & Electricals.',
    itemMeta ? `Context: ${itemMeta}.` : '',
    'CRITICAL PRODUCT FIDELITY RULES:',
    '1. Preserve the EXACT physical product from the input photograph with 100% accuracy: identical shape, proportions, colour, material finish (metal, glass, crystal, acrylic, matte plastic), count of parts/bulbs/switches, and any visible brand logo/markings.',
    '2. NEVER redesign, replace, distort, or hallucinate a different product.',
    '3. Completely REMOVE all unwanted background clutter: hands, fingers, shop shelves, price tags, stickers, packaging boxes, messy wires, background people, ugly floors, harsh flash glare, and shadows of the photographer.',
    '4. Enhance product clarity, straighten perspective subtly, fix exposure and white balance, remove dust/smudges, and produce a crisp, ultra-clean square 1:1 online store photograph with zero added text, watermarks, or badges.',
    `SCENE & BACKGROUND DIRECTION: ${PRESET_DIRECTIONS[preset]}`,
    body.customPrompt?.trim() ? `ADDITIONAL USER DIRECTION: ${body.customPrompt.trim()}` : '',
  ];

  return parts.filter(Boolean).join('\n');
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

export default async (req: Request, _context: Context) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const authorized = await verifyNeonToken(req.headers.get('authorization'));
  if (!authorized) {
    return jsonResponse({ error: 'Unauthorized. Please sign in to VAJRA first.' }, 401);
  }

  const body = (await req.json().catch(() => null)) as EditRequestBody | null;
  if (!body?.imageBase64 || !body?.mimeType) {
    return jsonResponse({ error: 'Missing imageBase64 or mimeType.' }, 400);
  }

  if (!process.env.GEMINI_API_KEY && !process.env.GOOGLE_GEMINI_BASE_URL) {
    return jsonResponse(
      { error: 'Netlify AI Gateway is not active yet. Ensure the project has been deployed to production.' },
      503
    );
  }

  const genAI = new GoogleGenAI({});
  const prompt = buildStudioPrompt(body);
  const modelsToTry = ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'];

  let lastError = 'AI image generation failed.';

  for (const model of modelsToTry) {
    try {
      const response = await genAI.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: body.mimeType,
                  data: body.imageBase64,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['IMAGE', 'TEXT'],
        },
      });

      const candidates = response.candidates || [];
      for (const candidate of candidates) {
        const parts = candidate.content?.parts || [];
        for (const part of parts) {
          if (part.inlineData?.data) {
            return jsonResponse({
              imageBase64: part.inlineData.data,
              mimeType: part.inlineData.mimeType || 'image/png',
              model,
            });
          }
        }
      }
      lastError = `Model ${model} returned no image output.`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return jsonResponse({ error: lastError }, 502);
};

export const config: Config = {
  path: '/api/ai-studio-edit',
  method: ['POST', 'OPTIONS'],
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
