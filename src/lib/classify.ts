import { prisma } from "./db.ts";
import { detectBrandSlug } from "./lidl/catalog.ts";

// Title-based classification service: derives brand/sub-brand, product type,
// category, power source and technical attributes from product titles (plus
// the crawler brand label). Multilingual (EN/DE/FR/ES/IT/PT/NL), word-boundary
// matching with longest-phrase priority, typed numeric extraction. The
// original title is never modified.
//
// Nothing here fabricates values: every extraction requires an explicit
// pattern match in the source text, and missing evidence stays Unknown/null.

export const POWER_SOURCES = ["Battery-powered", "Mains-powered", "Petrol", "Diesel", "Pneumatic", "Manual"] as const;
export type PowerSource = (typeof POWER_SOURCES)[number];

export const MOTOR_TYPES = ["Brushless", "Brushed"] as const;

export type Classification = {
  brandSlug?: string;
  productType?: string;
  categorySlug?: string;
  powerSource?: PowerSource | "Unknown";
  voltage?: number;
  powerW?: number;
  batteryPlatform?: string;
  motorType?: string;
  capacityAh?: number;
  torqueNm?: number;
  rpm?: number;
  discMm?: number;
  cuttingMm?: number;
  needsReview?: boolean;
};

// Titles arrive in many languages; normalise for matching only (lowercase,
// strip diacritics, single spaces) while the stored title stays untouched.
function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9./+ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// phrase match on token boundaries: "(^| )phrase(?= |$)" after normalisation
function phraseRe(phrase: string): RegExp {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^| )${esc}(?= |$)`);
}

function hasPhrase(haystack: string, phrase: string): boolean {
  return phraseRe(phrase).test(haystack);
}

// ---------- product types → categories (longest phrase wins) ----------

type TypeRule = { type: string; label: string; category?: string; phrases: string[] };

const TYPE_RULES: TypeRule[] = [
  {
    type: "impact-wrench",
    label: "Impact wrench",
    category: "power-tools",
    phrases: ["impact wrench", "impact driver", "schlagschrauber", "schlagschrauber", "boulonneuse a choc", "boulonneuse a choc", "llave de impacto", "llave de impacto", "chiave a impulso", "chave de impacto", "slagschroevendraaier", "impact wrench"],
  },
  {
    type: "angle-grinder",
    label: "Angle grinder",
    category: "power-tools",
    phrases: ["angle grinder", "winkelschleifer", "meuleuse d angle", "meuleuse", "amoladora angular", "amoladora", "levigatrice angolare", "levigatrice", "rebarbadora", "amoladora", "hoekslijper", "winkelschleifer"],
  },
  {
    type: "chainsaw",
    label: "Chainsaw",
    category: "power-tools",
    phrases: ["chainsaw", "chain saw", "kettensage", "tronconneuse", "motosierra", "motosega", "motosserra", "kettingzaag", "motosserra"],
  },
  {
    type: "circular-saw",
    label: "Circular saw",
    category: "power-tools",
    phrases: ["circular saw", "handkreissage", "kreissage", "scie circulaire", "sierra circular", "sega circolare", "serra circular", "cirkelzaag", "serra circular"],
  },
  {
    type: "jigsaw",
    label: "Jigsaw",
    category: "power-tools",
    phrases: ["jigsaw", "stichsage", "scie sauteuse", "sierra de calar", "sega alternativa", "serra tico tico", "decoupeerzaag"],
  },
  {
    type: "sabre-saw",
    label: "Sabre saw",
    category: "power-tools",
    phrases: ["reciprocating saw", "sabre saw", "sabelsage", "scie sabre", "sierra de sable", "sega sabre", "serra sabre", "reciprozaag"],
  },
  {
    type: "drill",
    label: "Drill / screwdriver",
    category: "power-tools",
    phrases: ["drill", "bohrmaschine", "bohrer", "perceuse", "taladro", "taladradora", "trapano", "furada", "furadeira", "parafusadeira", "atornillador", "visseuse", "avvitatore", "akkuschrauber", "schrauber", "boormachine", "schroefboormachine"],
  },
  {
    type: "sander",
    label: "Sander",
    category: "power-tools",
    phrases: ["sander", "exzenterschleifer", "schwingschleifer", "ponceuse", "lijadora", "schuurmachine", "ponceuse"],
  },
  {
    type: "pressure-washer",
    label: "Pressure washer",
    category: "cleaning-equipment",
    phrases: ["pressure washer", "hochdruckreiniger", "druckreiniger", "nettoyeur haute pression", "hidrolimpiadora", "idropulitrice", "hidrolavadora", "hogedrukreiniger", "hoge druk reiniger"],
  },
  {
    type: "lawn-mower",
    label: "Lawn mower",
    category: "garden-machinery",
    phrases: ["lawn mower", "rasenmaher", "tondeuse", "cortacesped", "tagliaerba", "cortarelva", "corta relva", "grasmaaier", "cortacesped"],
  },
  {
    type: "hedge-trimmer",
    label: "Hedge trimmer",
    category: "garden-machinery",
    phrases: ["hedge trimmer", "heckenschere", "taille haie", "cortasetos", "tagliasiepi", "corta sebes", "heggenschaar", "cortasetos"],
  },
  {
    type: "grass-trimmer",
    label: "Grass trimmer",
    category: "garden-machinery",
    phrases: ["grass trimmer", "rasentrimmer", "debroussailleuse", "desbrozadora", "decespugliatore", "rocadeira", "grastrimmer", "trimmer", "debroussailleuse"],
  },
  {
    type: "leaf-blower",
    label: "Leaf blower",
    category: "garden-machinery",
    phrases: ["leaf blower", "laubblaser", "souffleur", "soplador", "sopladora", "soffiatore", "soproador", "bladblazer", "aspirateur souffleur", "souffleur"],
  },
];

// ---------- power source keyword evidence ----------

const PNEUMATIC = ["pneumatic", "pneumatique", "pneumatisch", "pneumatica", "pneumatico", "neumatica", "neumatico", "druckluft", "ar comprimido", "ar comprimida", "aria compressa", "aire comprimido", "compressed air", "air powered"];
const PETROL = ["petrol", "benzin", "benzine", "essence", "gasolina", "benzina", "2 tak", "2 stroke petrol"];
const DIESEL = ["diesel"];
const BATTERY = ["cordless", "akku", "accu", "battery", "batterie", "bateria", "batteries", "sans fil", "senza filo", "inalambrico", "inalambrica", "sem fio", "sem fios", "draadloos", "rechargeable"];
const MANUAL = ["manual", "manuell", "manuelle", "manuale", "handbediend", "hand operated", "hand powered"];
const MAINS_WORDS = ["corded", "mains", "kabel", "cable", "fil", "filo", "electric", "elektrisch", "electrique", "electrica", "electrico", "elettrica", "elettrico", "eletrica", "eletrico", "netbetrieb", "secteur"];

const anyPhrase = (hay: string, phrases: string[]) => phrases.find((p) => hasPhrase(hay, p));

// ---------- technical value extraction ----------

function extractNumbersBefore(hay: string, unitRe: string): number[] {
  const re = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s?(?:${unitRe})(?= |$)`, "g");
  const out: number[] = [];
  for (const m of hay.matchAll(re)) {
    const v = Number(m[1].replace(",", "."));
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

function extractVoltage(hay: string): number | undefined {
  const values = extractNumbersBefore(hay, "v(?:olt)?\\b").filter((v) => v >= 1 && v <= 400);
  return values.length ? Math.max(...values) : undefined;
}

function extractPowerW(hay: string): number | undefined {
  const watt = extractNumbersBefore(hay, "w(?:att)?\\b").filter((v) => v >= 10 && v <= 20000);
  const kw = extractNumbersBefore(hay, "kw\\b").map((v) => v * 1000).filter((v) => v >= 100);
  const all = [...watt, ...kw];
  return all.length ? Math.max(...all) : undefined;
}

function extractRpm(hay: string): number | undefined {
  // ranges like "0 - 2000 rpm": the number right before the unit is the max
  const re = /(\d[\d., ]{0,9})\s?(?:rpm|u\/min|min-1|tr\/min|giri\/min|tpm)(?= |$)/g;
  const out: number[] = [];
  for (const m of hay.matchAll(re)) {
    const v = Number(m[1].replace(/[., ]/g, ""));
    if (Number.isFinite(v) && v >= 100) out.push(v);
  }
  return out.length ? Math.max(...out) : undefined;
}

function extractBatteryPlatform(hay: string): string | undefined {
  const xTeam = hay.match(/\bx\s?(\d{1,2})\s?v\b(?=.*\bteam\b)|\bteam\b[^a-z0-9]*\bx\s?(\d{1,2})\s?v\b|\b(\d{1,2})\s?v\s+team\b/);
  if (xTeam) {
    const v = xTeam[1] ?? xTeam[2] ?? xTeam[3];
    if (v) return `X ${v}V Team`;
  }
  if (/\bpxc\b/.test(hay)) return "X 20V Team";
  return undefined;
}

function extractMm(hay: string): number[] {
  return extractNumbersBefore(hay, "mm\\b").filter((v) => v >= 10 && v <= 600);
}

// ---------- the classifier ----------

export function classifyTitle(title: string | null | undefined, brandName?: string | null): Classification {
  if (!title || !title.trim()) return { powerSource: "Unknown" };
  const hay = normalize(title);
  const result: Classification = { powerSource: "Unknown" };

  // brand: label first, title as additional evidence (most specific wins)
  const brand = detectBrandSlug(brandName, title);
  if (brand) result.brandSlug = brand;

  // product type + category: longest matching phrase across all rules
  let best: { rule: TypeRule; phrase: string } | null = null;
  for (const rule of TYPE_RULES) {
    for (const p of rule.phrases) {
      if (hasPhrase(hay, p) && (!best || p.length > best.phrase.length)) best = { rule, phrase: p };
    }
  }
  if (best) {
    result.productType = best.rule.label;
    result.categorySlug = best.rule.category;
  }

  // power source: explicit evidence first, then voltage heuristics
  const voltage = extractVoltage(hay);
  const batteryWord = anyPhrase(hay, BATTERY);
  const mainsWord = anyPhrase(hay, MAINS_WORDS);
  if (anyPhrase(hay, PNEUMATIC)) result.powerSource = "Pneumatic";
  else if (anyPhrase(hay, PETROL)) result.powerSource = "Petrol";
  else if (anyPhrase(hay, DIESEL)) result.powerSource = "Diesel";
  else if (batteryWord) result.powerSource = "Battery-powered";
  else if (anyPhrase(hay, MANUAL)) result.powerSource = "Manual";
  else if (mainsWord) result.powerSource = "Mains-powered";
  else if (voltage != null && [110, 230, 240].includes(voltage)) result.powerSource = "Mains-powered";
  else if (voltage != null && voltage <= 60 && best) result.powerSource = "Battery-powered";
  // otherwise: Unknown — no fabrication

  // conflicting evidence (battery AND mains words) goes to the review queue
  if (batteryWord && mainsWord) result.needsReview = true;

  if (voltage != null) result.voltage = voltage;
  const powerW = extractPowerW(hay);
  if (powerW != null) result.powerW = powerW;
  const ah = extractNumbersBefore(hay, "ah\\b").filter((v) => v > 0 && v <= 40);
  if (ah.length) result.capacityAh = Math.max(...ah);
  const nm = extractNumbersBefore(hay, "n ?m\\b").filter((v) => v >= 1 && v <= 2000);
  if (nm.length) result.torqueNm = Math.max(...nm);
  const rpm = extractRpm(hay);
  if (rpm != null) result.rpm = rpm;

  const platform = extractBatteryPlatform(hay);
  if (platform) result.batteryPlatform = platform;

  const motor = anyPhrase(hay, ["brushless", "burstenlos", "sans balais", "sin escobillas", "senza spazzole", "sem escovas"]);
  if (motor) result.motorType = "Brushless";
  else if (anyPhrase(hay, ["brushed", "burstenmotor", "escobillas", "spazzole", "escovas", "carbon brush"])) result.motorType = "Brushed";

  // diameters: only when the tool type supports it and the mm value is
  // unambiguous (exactly one mm mention — otherwise it is likely a dimension)
  const mmValues = extractMm(hay);
  if (best && mmValues.length === 1) {
    const mm = mmValues[0];
    if (best.rule.type === "angle-grinder") result.discMm = mm;
    else if (["chainsaw", "circular-saw", "jigsaw", "sabre-saw"].includes(best.rule.type)) result.cuttingMm = mm;
  }

  return result;
}

// ---------- persistence ----------

type AttrDefs = Map<string, { id: number; dataType: string }>;
let defsCache: { defs: AttrDefs; at: number } | null = null;

async function attributeDefs(): Promise<AttrDefs> {
  if (defsCache && Date.now() - defsCache.at < 5 * 60_000) return defsCache.defs;
  const defs = new Map<string, { id: number; dataType: string }>();
  for (const d of await prisma.attributeDefinition.findMany({ select: { id: true, slug: true, dataType: true } })) {
    defs.set(d.slug, { id: d.id, dataType: d.dataType });
  }
  defsCache = { defs, at: Date.now() };
  return defs;
}

const TEXT_ATTRS: [keyof Classification, string][] = [
  ["powerSource", "power-source"],
  ["batteryPlatform", "battery-platform"],
  ["motorType", "motor-type"],
];
const NUMERIC_ATTRS: [keyof Classification, string][] = [
  ["voltage", "voltage"],
  ["powerW", "power"],
  ["capacityAh", "battery-capacity"],
  ["torqueNm", "torque"],
  ["rpm", "speed"],
  ["discMm", "disc-diameter"],
  ["cuttingMm", "cutting-diameter"],
];

// Classify one product from its current title and persist typed attributes.
// - skips products whose title has not changed since the last classification
// - never overwrites ProductAttribute rows with source "verified" (admin
//   corrections survive crawler updates)
// - never overwrites an admin-assigned brand (handled by the crawler's
//   brandSource flag)
// Safe to retry; failures must be caught by the caller.
export async function classifyProduct(erp: string, title: string, brandName?: string | null): Promise<void> {
  const product = await prisma.product.findUnique({
    where: { erpNumber: erp },
    select: { title: true, classifiedTitle: true, brandName: true },
  });
  if (!product) return;
  if (product.classifiedTitle === product.title) return; // unchanged, skip

  const c = classifyTitle(title ?? product.title, brandName ?? product.brandName);
  const defs = await attributeDefs();

  for (const [key, slug] of TEXT_ATTRS) {
    const value = c[key] as string | undefined;
    const def = defs.get(slug);
    if (!def || !value) continue;
    const existing = await prisma.productAttribute.findUnique({
      where: { erpNumber_attributeId: { erpNumber: erp, attributeId: def.id } },
    });
    if (existing?.source === "verified") continue;
    if (existing?.valueText === value) continue;
    await prisma.productAttribute.upsert({
      where: { erpNumber_attributeId: { erpNumber: erp, attributeId: def.id } },
      update: { valueText: value, source: "auto" },
      create: { erpNumber: erp, attributeId: def.id, valueText: value, source: "auto" },
    });
  }
  for (const [key, slug] of NUMERIC_ATTRS) {
    const value = c[key] as number | undefined;
    const def = defs.get(slug);
    if (!def || value == null) continue;
    const existing = await prisma.productAttribute.findUnique({
      where: { erpNumber_attributeId: { erpNumber: erp, attributeId: def.id } },
    });
    if (existing?.source === "verified") continue;
    if (existing?.valueNumber === value) continue;
    await prisma.productAttribute.upsert({
      where: { erpNumber_attributeId: { erpNumber: erp, attributeId: def.id } },
      update: { valueNumber: value, valueText: null, valueBoolean: null, source: "auto" },
      create: { erpNumber: erp, attributeId: def.id, valueNumber: value, source: "auto" },
    });
  }

  await prisma.product.update({
    where: { erpNumber: erp },
    data: {
      classifiedAt: new Date(),
      classifiedTitle: product.title,
      classificationState: c.needsReview ? "needs_review" : "auto",
    },
  });
}

// Reclassification pass: processes products whose title changed since the
// last classification (or that were never classified). Batched so it can run
// from an admin action button repeatedly until 0 processed.
export async function reclassifyBatch(limit = 500): Promise<{ processed: number; needsReview: number; remaining: number }> {
  let cursor = "";
  let processed = 0;
  let needsReview = 0;
  for (;;) {
    const rows = await prisma.product.findMany({
      where: { removed: false, erpNumber: { gt: cursor } },
      select: { erpNumber: true, title: true, brandName: true, classifiedTitle: true },
      orderBy: { erpNumber: "asc" },
      take: limit,
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].erpNumber;
    for (const p of rows) {
      if (p.classifiedTitle === p.title) continue;
      try {
        await classifyProduct(p.erpNumber, p.title, p.brandName);
        processed++;
        const state = await prisma.product.findUnique({ where: { erpNumber: p.erpNumber }, select: { classificationState: true } });
        if (state?.classificationState === "needs_review") needsReview++;
      } catch {
        // classification failures must never block the pass
      }
    }
    if (rows.length < limit) break;
  }
  const remaining = await prisma.product.count({ where: { removed: false, classificationState: null } });
  return { processed, needsReview, remaining };
}
