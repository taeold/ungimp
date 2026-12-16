export type PdbArg = [type: string, name: string, desc: string];
export type PdbRet = [type: string, name: string];

export interface PdbProc {
  /** Hyphenated GIMP PDB procedure name, e.g. "plug-in-gauss" */
  n: string;
  /** Short blurb */
  b: string;
  /** Arguments: [type, name, desc] */
  a: PdbArg[];
  /** Return values: [type, name] */
  r: PdbRet[];
}

export interface PdbSchema {
  gimp: string;
  types: Record<string, string>;
  fonts: string[];
  brushes: string[];
  gradients?: string[];
  patterns?: string[];
  constants: Record<string, number>;
  procs: PdbProc[];
}

export interface PdbIndex {
  schema: PdbSchema;
  byName: Map<string, PdbProc>;
  /** Maps hyphenated & underscore & camelCase (lowercased) -> canonical hyphenated name */
  aliasToName: Map<string, string>;
  /** Canonical JS-identifier constants (UNDERSCORE_CASE -> number) */
  jsConstants: Record<string, number>;
  /** Numeric LAYER_MODE_* value -> canonical constant name (non-legacy preferred) */
  layerModeNames: Map<number, string>;
  /** Minimal { [hyphenName]: retCount } injected into QuickJS for destructuring/handles */
  retCounts: Record<string, number>;
  /** Searchable lowercase cache */
  searchRows: Array<{ proc: PdbProc; nameLow: string; blurbLow: string; tokens: string[] }>;
}

const RESERVED_CONST_NAMES = new Set([
  "C",
  "EOF",
  "NAN",
  "INFINITY",
  "JSON",
  "GLOBAL",
  "GLOBALTHIS",
  "MATH",
  "OBJECT",
  "ARRAY",
  "STRING",
  "NUMBER",
  "BOOLEAN",
  "ERROR",
  "DATE",
  "MAP",
  "SET",
  "SYMBOL",
  "PROXY",
  "REFLECT",
  "PROMISE",
  "REGEXP",
  "INT8ARRAY",
  "UINT8ARRAY",
  "INT16ARRAY",
  "UINT16ARRAY",
  "INT32ARRAY",
  "UINT32ARRAY",
  "FLOAT32ARRAY",
  "FLOAT64ARRAY",
]);

export function toHyphenName(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase();
}

export function toJsName(hyphen: string): string {
  return hyphen.replace(/-/g, "_");
}

function compactKey(raw: string): string {
  return toHyphenName(raw).replace(/[^a-z0-9]/g, "");
}

export function buildPdbIndex(schema: PdbSchema): PdbIndex {
  const byName = new Map<string, PdbProc>();
  const aliasToName = new Map<string, string>();
  const retCounts: Record<string, number> = {};
  const searchRows: PdbIndex["searchRows"] = [];

  for (const proc of schema.procs) {
    byName.set(proc.n, proc);
    aliasToName.set(proc.n.toLowerCase(), proc.n);
    aliasToName.set(toJsName(proc.n).toLowerCase(), proc.n);
    const ck = compactKey(proc.n);
    if (!aliasToName.has(ck)) aliasToName.set(ck, proc.n);
    retCounts[proc.n] = proc.r.length;

    const nameLow = proc.n.toLowerCase();
    const blurbLow = (proc.b || "").toLowerCase();
    searchRows.push({
      proc,
      nameLow,
      blurbLow,
      tokens: nameLow.split("-").filter(Boolean),
    });
  }

  const jsConstants: Record<string, number> = {
    TRUE: 1,
    FALSE: 0,
    RUN_INTERACTIVE: 0,
    RUN_NONINTERACTIVE: 1,
    RUN_WITH_LAST_VALS: 2,
  };
  for (const [k, v] of Object.entries(schema.constants || {})) {
    const jsKey = k.replace(/-/g, "_");
    if (!/^[A-Z][A-Z0-9_]+$/.test(jsKey)) continue;
    if (RESERVED_CONST_NAMES.has(jsKey)) continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      jsConstants[jsKey] = v;
    }
  }

  const layerModeNames = new Map<number, string>();
  for (const [k, v] of Object.entries(jsConstants)) {
    if (!k.startsWith("LAYER_MODE_")) continue;
    const prev = layerModeNames.get(v);
    if (!prev || (prev.endsWith("_LEGACY") && !k.endsWith("_LEGACY"))) {
      layerModeNames.set(v, k);
    }
  }

  return { schema, byName, aliasToName, jsConstants, layerModeNames, retCounts, searchRows };
}

let cachedPromise: Promise<PdbIndex> | null = null;

export function loadPdb(url = "/gimp-pdb.json"): Promise<PdbIndex> {
  if (!cachedPromise) {
    cachedPromise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
        return res.json() as Promise<PdbSchema>;
      })
      .then(buildPdbIndex)
      .catch((err) => {
        cachedPromise = null;
        throw err;
      });
  }
  return cachedPromise;
}

export function resolveProc(index: PdbIndex, raw: string): PdbProc | null {
  const direct = index.byName.get(raw);
  if (direct) return direct;
  const hyp = toHyphenName(raw);
  const byHyp = index.byName.get(hyp);
  if (byHyp) return byHyp;
  const alias = index.aliasToName.get(raw.toLowerCase()) || index.aliasToName.get(compactKey(raw));
  return alias ? index.byName.get(alias) || null : null;
}

function levenshtein(a: string, b: string, maxDist = 12): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

export function suggestProcs(index: PdbIndex, raw: string, limit = 5): string[] {
  const q = toHyphenName(raw);
  if (!q) return [];
  const qTokens = q.split("-").filter((t) => t.length > 1 && t !== "gimp" && t !== "plug" && t !== "in");
  const scored: Array<{ name: string; score: number }> = [];

  for (const row of index.searchRows) {
    let score = 0;
    if (row.nameLow.includes(q)) score += 60;
    let overlap = 0;
    for (const qt of qTokens) {
      if (row.tokens.includes(qt)) {
        overlap++;
        score += 22;
      } else if (row.nameLow.includes(qt)) {
        score += 10;
      }
    }
    if (qTokens.length > 0 && overlap === qTokens.length) score += 20;
    const dist = levenshtein(q, row.nameLow, 10);
    if (dist <= 10) score += (11 - dist) * 6;
    if (score > 14) scored.push({ name: row.proc.n, score });
  }

  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit).map((s) => s.name);
}

export function formatSignature(proc: PdbProc): string {
  const args = proc.a.map(([t, nm]) => `${toJsName(nm)}: ${t}`).join(", ");
  let ret = "void";
  if (proc.r.length === 1) ret = proc.r[0][0];
  else if (proc.r.length > 1) ret = `[${proc.r.map(([t, nm]) => `${toJsName(nm)}: ${t}`).join(", ")}]`;
  return `pdb.${toJsName(proc.n)}(${args}) -> ${ret}`;
}

export interface PdbSearchHit {
  name: string;
  js: string;
  blurb: string;
  args?: Array<{ name: string; type: string; desc: string }>;
  returns?: Array<{ name: string; type: string }>;
}

export function searchPdb(
  index: PdbIndex,
  query: string,
  opts: { limit?: number; offset?: number; detail?: boolean; category?: string } = {}
): { total: number; offset: number; results: PdbSearchHit[]; constants?: Record<string, number> } {
  const limit = Math.max(1, Math.min(40, Math.round(opts.limit ?? 12)));
  const offset = Math.max(0, Math.round(opts.offset ?? 0));
  const qRaw = String(query || "").trim().toLowerCase();
  const qNorm = qRaw.replace(/[\s_]+/g, "-");
  const terms = qNorm.split("-").filter(Boolean);
  const cat = String(opts.category || "").trim().toLowerCase();

  const hits: Array<{ proc: PdbProc; score: number }> = [];
  for (const row of index.searchRows) {
    if (cat === "plugin" && !row.nameLow.startsWith("plug-in-")) continue;
    if (cat === "core" && !row.nameLow.startsWith("gimp-")) continue;
    if (cat === "file" && !row.nameLow.startsWith("file-")) continue;

    if (terms.length === 0) {
      hits.push({ proc: row.proc, score: 1 });
      continue;
    }

    let score = 0;
    if (row.nameLow === qNorm) score += 200;
    else if (row.nameLow.startsWith(qNorm)) score += 100;
    else if (row.nameLow.includes(qNorm)) score += 60;

    let matchedTerms = 0;
    for (const term of terms) {
      if (row.tokens.includes(term)) {
        matchedTerms++;
        score += 35;
      } else if (row.nameLow.includes(term)) {
        matchedTerms++;
        score += 20;
      } else if (row.blurbLow.includes(term)) {
        matchedTerms++;
        score += 8;
      }
    }
    if (matchedTerms === 0) continue;
    if (matchedTerms === terms.length) score += 30;
    // Slight preference for non-deprecated procedures
    if (row.blurbLow.includes("deprecated")) score -= 25;
    hits.push({ proc: row.proc, score });
  }

  hits.sort((a, b) => b.score - a.score || a.proc.n.localeCompare(b.proc.n));
  const slice = hits.slice(offset, offset + limit);
  const includeDetail = opts.detail ?? slice.length <= 5;

  const results: PdbSearchHit[] = slice.map(({ proc }) => {
    const base: PdbSearchHit = {
      name: proc.n,
      js: formatSignature(proc),
      blurb: proc.b,
    };
    if (includeDetail) {
      base.args = proc.a.map(([type, name, desc]) => ({ name, type, desc }));
      base.returns = proc.r.map(([type, name]) => ({ name, type }));
    }
    return base;
  });

  // Also include up to 40 matching GIMP constants when searching (skip *_LEGACY unless asked)
  let matchedConsts: Record<string, number> | undefined;
  if (terms.length > 0) {
    const wantLegacy = terms.includes("legacy");
    const entries: Array<[string, number]> = [];
    for (const [k, v] of Object.entries(index.jsConstants)) {
      const kl = k.toLowerCase();
      if (!wantLegacy && kl.endsWith("_legacy")) continue;
      if (terms.every((t) => kl.includes(t))) {
        entries.push([k, v]);
        if (entries.length >= 40) break;
      }
    }
    if (entries.length > 0) matchedConsts = Object.fromEntries(entries);
  }

  return { total: hits.length, offset, results, ...(matchedConsts ? { constants: matchedConsts } : {}) };
}
