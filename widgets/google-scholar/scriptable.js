// Google Scholar Recent Citation Growth Widget for iPhone Scriptable
// Source repo: https://github.com/jacklxc/widget-creator
//
// Features:
//   - Direct iPhone fetch from Google Scholar (throttled to once every 6 hours)
//   - Persists schema v2 history & per-paper citation deltas in iCloud `Scriptable/scholar.json`
//   - Focuses on SHORT-TERM daily new citations and WHICH specific papers gained citations
//   - Respects CAPTCHA/rate-limits: never bypasses, backs off 12h, falls back to iCloud/GitHub/cache
//
// Widget Parameter (optional):
//   - Empty: auto (iPhone direct fetch if >6h stale, otherwise freshest of iCloud/GitHub)
//   - "refresh": force one direct fetch now (when testing in-app)
//   - "icloud": read only iCloud `Scriptable/scholar.json` (no network fetch)
//   - "no-direct": skip direct Scholar fetch, use GitHub/iCloud only
//   - "https://...": override fallback remote JSON URL

const DEFAULT_SCHOLAR_ID = "DfYeDPwAAAAJ";
const DEFAULT_DATA_URL =
  "https://raw.githubusercontent.com/jacklxc/widget-creator/main/data/scholar.json";
const ICLOUD_FILENAME = "scholar.json";
const CACHE_FILENAME = "google-scholar-widget-cache.json";
const META_FILENAME = "google-scholar-widget-meta.json";

const DIRECT_REFRESH_MS = 6 * 60 * 60 * 1000; // 6 hours
const BLOCK_BACKOFF_MS = 12 * 60 * 60 * 1000; // 12 hours after block/captcha
const MAX_HISTORY_DAYS = 90;
const MAX_DAILY_GAINS = 30;
const MAX_PAPER_SNAPSHOT_DAYS = 60;
const MAX_TOP_PAPERS = 8;
const MAX_RECENT_GAINERS = 10;
const REQUEST_TIMEOUT = 12;

const BLOCK_MARKERS = [
  "gs_captcha_ccl",
  "unusual traffic",
  "/sorry/index",
  "recaptcha",
  "g-recaptcha",
  "automated queries",
  "not a robot",
];

const THEME = {
  bgTop: Color.dynamic(new Color("#FFFFFF"), new Color("#0E1117")),
  bgBottom: Color.dynamic(new Color("#F4F6FA"), new Color("#161B26")),
  textPrimary: Color.dynamic(new Color("#0F172A"), new Color("#F8FAFC")),
  textSecondary: Color.dynamic(new Color("#475569"), new Color("#94A3B8")),
  textMuted: Color.dynamic(new Color("#64748B"), new Color("#64748B")),
  accent: Color.dynamic(new Color("#2563EB"), new Color("#60A5FA")),
  barMuted: Color.dynamic(new Color("#CBD5E1"), new Color("#334155")),
  positiveBg: Color.dynamic(new Color("#16A34A", 0.13), new Color("#22C55E", 0.22)),
  positiveText: Color.dynamic(new Color("#15803D"), new Color("#4ADE80")),
  neutralBg: Color.dynamic(new Color("#64748B", 0.11), new Color("#94A3B8", 0.16)),
  neutralText: Color.dynamic(new Color("#475569"), new Color("#CBD5E1")),
  divider: Color.dynamic(new Color("#0F172A", 0.08), new Color("#FFFFFF", 0.09)),
};

// ---------------- Text & HTML Helpers ----------------

function decodeHtml(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&nbsp;/g, " ");
}

function stripTags(str) {
  return decodeHtml(String(str || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function toInt(val, fallback = null) {
  if (val === null || val === undefined || typeof val === "boolean") return fallback;
  if (typeof val === "number" && isFinite(val)) return Math.trunc(val);
  const cleaned = String(val).replace(/[^\d-]/g, "");
  if (!cleaned || cleaned === "-") return fallback;
  const n = parseInt(cleaned, 10);
  return isNaN(n) ? fallback : n;
}

function makePaperId(title, url) {
  if (url) {
    const m = String(url).match(/citation_for_view=([^&]+)/i);
    if (m && m[1]) {
      const decoded = decodeURIComponent(m[1]);
      const parts = decoded.split(":");
      const token = parts[parts.length - 1].trim();
      if (token) return `gs_${token}`;
    }
  }
  // Simple deterministic FNV-1a 32-bit hash fallback
  const norm = String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  let h = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `t_${h.toString(16)}`;
}

// ---------------- Google Scholar Parser & Merger (schema v2) ----------------

function parseGoogleScholarHtml(pageHtml, scholarId) {
  const htmlStr = String(pageHtml || "");
  const lower = htmlStr.toLowerCase();
  if (BLOCK_MARKERS.some((m) => lower.includes(m))) {
    return { ok: false, blocked: true, error: "CAPTCHA/anti-bot page detected" };
  }

  const nameMatch = htmlStr.match(/<div[^>]*id=["']gsc_prf_in["'][^>]*>([\s\S]*?)<\/div>/i);
  const affilMatch = htmlStr.match(/<div[^>]*class=["'][^"']*\bgsc_prf_il\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);

  const statCells = [];
  const statRe = /<td[^>]*class=["'][^"']*\bgsc_rsb_std\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi;
  let sm;
  while ((sm = statRe.exec(htmlStr)) !== null) {
    statCells.push(stripTags(sm[1]));
  }
  if (statCells.length < 6) {
    return { ok: false, blocked: false, error: `Stats table missing (${statCells.length} cells)` };
  }

  const citations = toInt(statCells[0]);
  const citations5y = toInt(statCells[1]);
  const hIndex = toInt(statCells[2]);
  const hIndex5y = toInt(statCells[3]);
  const i10Index = toInt(statCells[4]);
  const i10Index5y = toInt(statCells[5]);
  if (citations === null || hIndex === null || i10Index === null) {
    return { ok: false, blocked: false, error: "Failed parsing integer metrics" };
  }

  const papers = [];
  const rowRe = /<tr[^>]*class=["'][^"']*\bgsc_a_tr\b[^"']*["'][^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(htmlStr)) !== null) {
    const rowHtml = rm[1];
    const titleMatch = rowHtml.match(/<a\b([^>]*\bgsc_a_at\b[^>]*)>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;
    const attrs = titleMatch[1];
    const title = stripTags(titleMatch[2]);
    if (!title) continue;

    let url = "";
    const hrefMatch = attrs.match(/href=["']([^"']*)["']/i);
    if (hrefMatch && hrefMatch[1]) {
      const href = decodeHtml(hrefMatch[1]);
      url = href.startsWith("http") ? href : `https://scholar.google.com${href.startsWith("/") ? "" : "/"}${href}`;
    }

    const grayMatches = [];
    const grayRe = /<div[^>]*class=["'][^"']*\bgs_gray\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
    let gm;
    while ((gm = grayRe.exec(rowHtml)) !== null) {
      grayMatches.push(stripTags(gm[1]));
    }
    const venue = grayMatches.length >= 2 ? grayMatches[1] : "";

    const citeMatch = rowHtml.match(/<a[^>]*class=["'][^"']*\bgsc_a_ac\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    const paperCitations = citeMatch ? toInt(stripTags(citeMatch[1]), 0) : 0;

    const yearMatch = rowHtml.match(/<span[^>]*class=["'][^"']*\bgsc_a_hc\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const year = yearMatch ? toInt(stripTags(yearMatch[1]), null) : null;

    papers.push({
      id: makePaperId(title, url),
      title,
      year,
      citations: paperCitations || 0,
      venue,
      url,
    });
  }

  papers.sort((a, b) => (b.citations - a.citations) || ((b.year || 0) - (a.year || 0)));

  return {
    ok: true,
    snapshot: {
      source: "iphone_direct",
      scholar_id: scholarId,
      profile_url: `https://scholar.google.com/citations?user=${encodeURIComponent(scholarId)}&hl=en`,
      name: nameMatch ? stripTags(nameMatch[1]) : scholarId,
      affiliation: affilMatch ? stripTags(affilMatch[1]) : "",
      citations,
      citations_5y: citations5y,
      h_index: hIndex,
      h_index_5y: hIndex5y,
      i10_index: i10Index,
      i10_index_5y: i10Index5y,
      papers,
    },
  };
}

function isoDateUTC(dateObj) {
  return dateObj.toISOString().slice(0, 10);
}

function shiftIsoDate(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return isoDateUTC(d);
}

function baselineOnOrBefore(history, targetIso) {
  let found = null;
  for (let i = 0; i < history.length; i++) {
    if (history[i].date <= targetIso) found = history[i];
  }
  return found;
}

function countOnOrBefore(snapshots, targetIso) {
  const dates = Object.keys(snapshots).filter((d) => d <= targetIso).sort();
  if (!dates.length) return null;
  return snapshots[dates[dates.length - 1]];
}

function prunePaperSnapshots(snapshots, todayIso, keepDays = MAX_PAPER_SNAPSHOT_DAYS) {
  const dates = Object.keys(snapshots).sort();
  if (!dates.length) return {};
  const cutoffIso = shiftIsoDate(todayIso, -keepDays);
  const before = dates.filter((d) => d < cutoffIso);
  const inside = dates.filter((d) => d >= cutoffIso);

  const out = {};
  if (before.length) {
    const anchor = before[before.length - 1];
    out[anchor] = snapshots[anchor];
  }
  for (const d of inside) {
    const val = snapshots[d];
    const keys = Object.keys(out).sort();
    if (!keys.length || val !== out[keys[keys.length - 1]]) {
      out[d] = val;
    }
  }
  if (!Object.keys(out).length) {
    const last = dates[dates.length - 1];
    out[last] = snapshots[last];
  }
  return out;
}

function computeDeltas(history) {
  const emptyFull = { citations: null, h_index: null, i10_index: null, baseline_date: null };
  const emptyCite = { citations: null, baseline_date: null };
  if (!history.length) {
    return {
      vs_previous: emptyFull,
      last_7d: emptyCite,
      last_30d: emptyCite,
      since_start: emptyCite,
    };
  }
  const latest = history[history.length - 1];
  const prev = history.length >= 2 ? history[history.length - 2] : null;
  const earliest = history[0];
  const win = (days) => {
    const b = baselineOnOrBefore(history, shiftIsoDate(latest.date, -days));
    return b ? { citations: latest.citations - b.citations, baseline_date: b.date } : emptyCite;
  };
  return {
    vs_previous: prev
      ? {
          citations: latest.citations - prev.citations,
          h_index: latest.h_index - prev.h_index,
          i10_index: latest.i10_index - prev.i10_index,
          baseline_date: prev.date,
        }
      : emptyFull,
    last_7d: win(7),
    last_30d: win(30),
    since_start: prev
      ? { citations: latest.citations - earliest.citations, baseline_date: earliest.date }
      : emptyCite,
  };
}

function computeDailyGains(history) {
  if (history.length < 2) return [];
  const gains = [];
  for (let i = 1; i < history.length; i++) {
    gains.push({
      date: history[i].date,
      gain: history[i].citations - history[i - 1].citations,
      citations: history[i].citations,
    });
  }
  return gains.slice(-MAX_DAILY_GAINS);
}

function mergeSnapshot(existing, snapshot, nowDate = new Date()) {
  const todayIso = isoDateUTC(nowDate);
  const updatedAt = nowDate.toISOString().replace(/\.\d{3}Z$/, "Z");

  // 1. Global history (last 90 days)
  const histMap = {};
  if (existing && Array.isArray(existing.history)) {
    for (const h of existing.history) {
      if (h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.date || ""))) {
        const c = toInt(h.citations);
        const hi = toInt(h.h_index);
        const i10 = toInt(h.i10_index);
        if (c !== null && hi !== null && i10 !== null) {
          histMap[h.date] = { date: h.date, citations: c, h_index: hi, i10_index: i10 };
        }
      }
    }
  }
  histMap[todayIso] = {
    date: todayIso,
    citations: snapshot.citations,
    h_index: snapshot.h_index,
    i10_index: snapshot.i10_index,
  };
  const sortedHistory = Object.keys(histMap).sort().map((d) => histMap[d]).slice(-MAX_HISTORY_DAYS);
  const prevGlobalDate = sortedHistory.length >= 2 ? sortedHistory[sortedHistory.length - 2].date : null;
  const globalStartDate = sortedHistory[0].date;
  const d7Iso = shiftIsoDate(todayIso, -7);
  const d30Iso = shiftIsoDate(todayIso, -30);

  // 2. Per-paper compact history
  const migratingFromV1 = !(existing && existing.paper_history && typeof existing.paper_history === "object");
  const paperHistory = {};
  if (!migratingFromV1) {
    for (const [pid, info] of Object.entries(existing.paper_history)) {
      if (!info || typeof info !== "object") continue;
      const snaps = {};
      if (info.snapshots && typeof info.snapshots === "object") {
        for (const [d, v] of Object.entries(info.snapshots)) {
          const iv = toInt(v);
          if (/^\d{4}-\d{2}-\d{2}$/.test(d) && iv !== null) snaps[d] = iv;
        }
      }
      const sKeys = Object.keys(snaps).sort();
      paperHistory[pid] = {
        title: String(info.title || ""),
        year: toInt(info.year),
        venue: String(info.venue || ""),
        url: String(info.url || ""),
        first_seen: String(info.first_seen || (sKeys.length ? sKeys[0] : todayIso)),
        snapshots: snaps,
      };
    }
  }

  for (const p of snapshot.papers || []) {
    if (!p.title) continue;
    const pid = p.id || makePaperId(p.title, p.url);
    const rec = paperHistory[pid];
    if (!rec) {
      paperHistory[pid] = {
        title: p.title,
        year: toInt(p.year),
        venue: String(p.venue || ""),
        url: String(p.url || ""),
        first_seen: todayIso,
        snapshots: { [todayIso]: p.citations || 0 },
      };
    } else {
      rec.title = p.title;
      rec.year = toInt(p.year);
      if (p.venue) rec.venue = String(p.venue);
      if (p.url) rec.url = String(p.url);
      rec.snapshots[todayIso] = p.citations || 0;
    }
  }

  const hasGlobal7d = baselineOnOrBefore(sortedHistory, d7Iso) !== null;
  const hasGlobal30d = baselineOnOrBefore(sortedHistory, d30Iso) !== null;
  const paperRows = [];
  const prunedPaperHistory = {};

  for (const [pid, rec] of Object.entries(paperHistory)) {
    const sDates = Object.keys(rec.snapshots).sort();
    if (!sDates.length) continue;
    const curCit = rec.snapshots[sDates[sDates.length - 1]];
    const isNew = !migratingFromV1 && rec.first_seen === todayIso && prevGlobalDate !== null;

    const prevCit = prevGlobalDate ? countOnOrBefore(rec.snapshots, prevGlobalDate) : null;
    const deltaPrev = prevCit !== null ? curCit - prevCit : null;

    const base7 = hasGlobal7d ? countOnOrBefore(rec.snapshots, d7Iso) : null;
    const delta7d = base7 !== null ? curCit - base7 : null;

    const base30 = hasGlobal30d ? countOnOrBefore(rec.snapshots, d30Iso) : null;
    const delta30d = base30 !== null ? curCit - base30 : null;

    const earliestD = sDates[0];
    const deltaSinceStart = earliestD < todayIso ? curCit - rec.snapshots[earliestD] : null;

    paperRows.push({
      id: pid,
      title: rec.title,
      year: rec.year,
      citations: curCit,
      delta_prev: deltaPrev,
      delta_7d: delta7d,
      delta_30d: delta30d,
      delta_since_start: deltaSinceStart,
      is_new: isNew,
      venue: rec.venue,
      url: rec.url,
    });
    prunedPaperHistory[pid] = {
      title: rec.title,
      year: rec.year,
      venue: rec.venue,
      url: rec.url,
      first_seen: rec.first_seen,
      snapshots: prunePaperSnapshots(rec.snapshots, todayIso),
    };
  }

  const gainers = paperRows.filter(
    (p) =>
      (p.delta_7d || 0) > 0 ||
      (p.delta_prev || 0) > 0 ||
      (p.delta_30d || 0) > 0 ||
      (p.delta_since_start || 0) > 0 ||
      p.is_new
  );
  gainers.sort((a, b) => {
    const keys = [
      ["delta_7d", -1],
      ["delta_prev", -1],
      ["delta_30d", -1],
      ["delta_since_start", -1],
    ];
    for (const [k, def] of keys) {
      const av = a[k] !== null ? a[k] : def;
      const bv = b[k] !== null ? b[k] : def;
      if (bv !== av) return bv - av;
    }
    if (a.is_new !== b.is_new) return a.is_new ? -1 : 1;
    return b.citations - a.citations;
  });

  const topPapers = [...paperRows]
    .sort((a, b) => (b.citations - a.citations) || ((b.year || 0) - (a.year || 0)))
    .slice(0, MAX_TOP_PAPERS);

  const prevMetrics = (existing && existing.metrics) || {};
  return {
    schema_version: 2,
    source: snapshot.source,
    author: {
      name: snapshot.name,
      affiliation: snapshot.affiliation,
      scholar_id: snapshot.scholar_id,
      profile_url: snapshot.profile_url,
    },
    updated_at: updatedAt,
    tracking_since: globalStartDate,
    metrics: {
      citations: snapshot.citations,
      citations_5y: snapshot.citations_5y !== null ? snapshot.citations_5y : prevMetrics.citations_5y ?? null,
      h_index: snapshot.h_index,
      h_index_5y: snapshot.h_index_5y !== null ? snapshot.h_index_5y : prevMetrics.h_index_5y ?? null,
      i10_index: snapshot.i10_index,
      i10_index_5y: snapshot.i10_index_5y !== null ? snapshot.i10_index_5y : prevMetrics.i10_index_5y ?? null,
    },
    deltas: computeDeltas(sortedHistory),
    daily_gains: computeDailyGains(sortedHistory),
    recent_gainers: gainers.slice(0, MAX_RECENT_GAINERS),
    history: sortedHistory,
    top_papers: topPapers,
    paper_history: prunedPaperHistory,
  };
}

// ---------------- Storage & Network ----------------

function readLocalJson(filename) {
  try {
    const fm = FileManager.local();
    const path = fm.joinPath(fm.documentsDirectory(), filename);
    if (!fm.fileExists(path)) return null;
    return JSON.parse(fm.readString(path));
  } catch (_) {
    return null;
  }
}

function writeLocalJson(filename, data) {
  try {
    const fm = FileManager.local();
    fm.writeString(fm.joinPath(fm.documentsDirectory(), filename), JSON.stringify(data));
  } catch (_) {}
}

async function readICloudJson(filename) {
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), filename);
    if (!fm.fileExists(path)) return null;
    if (!fm.isFileDownloaded(path)) await fm.downloadFileFromiCloud(path);
    return JSON.parse(fm.readString(path));
  } catch (_) {
    return null;
  }
}

function writeICloudJson(filename, data) {
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), filename);
    fm.writeString(path, JSON.stringify(data, null, 2) + "\n");
    return true;
  } catch (_) {
    return false;
  }
}

async function fetchRemoteJson(url) {
  try {
    const req = new Request(url);
    req.timeoutInterval = REQUEST_TIMEOUT;
    const parsed = await req.loadJSON();
    return parsed && parsed.metrics ? parsed : null;
  } catch (_) {
    return null;
  }
}

async function fetchScholarDirect(scholarId) {
  const url = `https://scholar.google.com/citations?user=${encodeURIComponent(scholarId)}&hl=en&sortby=cited&cstart=0&pagesize=100`;
  try {
    const req = new Request(url);
    req.timeoutInterval = REQUEST_TIMEOUT;
    req.headers = {
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
    };
    const body = await req.loadString();
    const status = req.response ? req.response.statusCode : 200;
    if (status === 403 || status === 429 || status === 503) {
      return { ok: false, blocked: true, error: `HTTP ${status}` };
    }
    if (status >= 400) {
      return { ok: false, blocked: false, error: `HTTP ${status}` };
    }
    return parseGoogleScholarHtml(body, scholarId);
  } catch (err) {
    return { ok: false, blocked: false, error: String(err) };
  }
}

function timestampMs(data) {
  if (!data || !data.updated_at) return 0;
  const ms = Date.parse(data.updated_at);
  return isNaN(ms) ? 0 : ms;
}

async function loadBestData(paramRaw) {
  const param = (paramRaw || "").trim();
  const mode = param.toLowerCase();
  const remoteUrl = /^https?:\/\//i.test(param) ? param : DEFAULT_DATA_URL;

  const icloud = await readICloudJson(ICLOUD_FILENAME);
  const validICloud = icloud && icloud.metrics ? icloud : null;

  if (mode === "icloud") {
    if (validICloud) {
      writeLocalJson(CACHE_FILENAME, validICloud);
      return { data: validICloud, sourceLabel: "iCloud" };
    }
    const cached = readLocalJson(CACHE_FILENAME);
    return cached ? { data: cached, sourceLabel: "cached" } : { data: null, sourceLabel: "none" };
  }

  const cached = readLocalJson(CACHE_FILENAME);
  let base = validICloud;
  let baseLabel = "iCloud";
  if (!base && cached && cached.metrics) {
    base = cached;
    baseLabel = "cached";
  }

  const nowMs = Date.now();
  const meta = readLocalJson(META_FILENAME) || {};
  const lastBlockedMs = meta.blocked_at ? Date.parse(meta.blocked_at) : 0;
  const inBackoff = !isNaN(lastBlockedMs) && nowMs - lastBlockedMs < BLOCK_BACKOFF_MS;
  const forceRefresh = mode === "refresh";
  const allowDirect = mode !== "no-direct";
  const baseAgeMs = nowMs - timestampMs(base);
  const scholarId = (base && base.author && base.author.scholar_id) || DEFAULT_SCHOLAR_ID;

  // 1. Try direct iPhone fetch when allowed & stale (or explicitly forced)
  if (allowDirect && (forceRefresh || (!inBackoff && baseAgeMs > DIRECT_REFRESH_MS))) {
    const directRes = await fetchScholarDirect(scholarId);
    if (directRes.ok) {
      const merged = mergeSnapshot(base, directRes.snapshot, new Date(nowMs));
      writeLocalJson(CACHE_FILENAME, merged);
      writeICloudJson(ICLOUD_FILENAME, merged);
      writeLocalJson(META_FILENAME, { last_ok_at: merged.updated_at, blocked_at: null });
      return { data: merged, sourceLabel: "Direct" };
    }
    if (directRes.blocked) {
      writeLocalJson(META_FILENAME, {
        ...meta,
        blocked_at: new Date(nowMs).toISOString(),
        last_error: directRes.error,
      });
      if (base) {
        return { data: base, sourceLabel: `${baseLabel} · blocked` };
      }
    }
  }

  // 2. Compare with remote GitHub JSON if present
  const remote = await fetchRemoteJson(remoteUrl);
  let chosen = base;
  let sourceLabel = baseLabel;
  if (remote && (!chosen || timestampMs(remote) > timestampMs(chosen))) {
    chosen = remote;
    sourceLabel = "GitHub";
  }

  if (chosen) {
    writeLocalJson(CACHE_FILENAME, chosen);
    if (inBackoff && allowDirect && sourceLabel !== "Direct") {
      sourceLabel = `${sourceLabel} · cooldown`;
    }
    return { data: chosen, sourceLabel };
  }
  return { data: null, sourceLabel: "none" };
}

// ---------------- UI Rendering ----------------

function makeBackgroundGradient() {
  const grad = new LinearGradient();
  grad.colors = [THEME.bgTop, THEME.bgBottom];
  grad.locations = [0, 1];
  grad.startPoint = new Point(0, 0);
  grad.endPoint = new Point(0, 1);
  return grad;
}

function fmtNum(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  return n.toLocaleString("en-US");
}

function fmtDelta(n, suffix) {
  if (typeof n !== "number" || !isFinite(n)) return suffix ? `— ${suffix}` : "—";
  const sign = n > 0 ? "+" : "";
  return suffix ? `${sign}${fmtNum(n)} ${suffix}` : `${sign}${fmtNum(n)}`;
}

function fmtPaperDelta(paper) {
  if (!paper) return { text: "", isGain: false };
  if (paper.is_new) return { text: "NEW", isGain: true };
  if (typeof paper.delta_7d === "number" && paper.delta_7d > 0) {
    return { text: `+${paper.delta_7d} · 7d`, isGain: true };
  }
  if (typeof paper.delta_prev === "number" && paper.delta_prev > 0) {
    return { text: `+${paper.delta_prev}`, isGain: true };
  }
  if (typeof paper.delta_30d === "number" && paper.delta_30d > 0) {
    return { text: `+${paper.delta_30d} · 30d`, isGain: true };
  }
  if (typeof paper.delta_since_start === "number" && paper.delta_since_start > 0) {
    return { text: `+${paper.delta_since_start}`, isGain: true };
  }
  return { text: fmtNum(paper.citations), isGain: false };
}

function pickPrimaryDelta(deltas) {
  const d = deltas || {};
  if (d.last_7d && typeof d.last_7d.citations === "number") {
    return { value: d.last_7d.citations, label: "7d" };
  }
  if (d.vs_previous && typeof d.vs_previous.citations === "number") {
    return { value: d.vs_previous.citations, label: "new" };
  }
  if (d.since_start && typeof d.since_start.citations === "number") {
    return { value: d.since_start.citations, label: "total+" };
  }
  return { value: null, label: "7d" };
}

function fmtUpdatedAt(iso, sourceLabel) {
  if (!iso) return sourceLabel;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return sourceLabel;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}/${dd} · ${sourceLabel}`;
}

function shortDate(isoDate) {
  if (!isoDate || isoDate.length < 10) return "";
  return isoDate.slice(5).replace("-", "/");
}

function addPill(parent, text, isPositive, fontSize = 9) {
  const pill = parent.addStack();
  pill.cornerRadius = 5;
  pill.setPadding(2, 5.5, 2, 5.5);
  pill.backgroundColor = isPositive ? THEME.positiveBg : THEME.neutralBg;
  const t = pill.addText(text);
  t.font = Font.boldSystemFont(fontSize);
  t.textColor = isPositive ? THEME.positiveText : THEME.neutralText;
  t.lineLimit = 1;
  return pill;
}

function drawDailyGainsChart(dailyGains, width, height, maxBars, showLabels) {
  const scale = 2;
  const items = (dailyGains || []).slice(-maxBars);
  if (!items.length) return null;

  const ctx = new DrawContext();
  ctx.size = new Size(width * scale, height * scale);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const maxGain = Math.max(...items.map((x) => Math.max(0, x.gain || 0)), 1);
  const labelH = showLabels ? 13 * scale : 2 * scale;
  const topPad = 11 * scale;
  const barAreaH = height * scale - labelH - topPad;
  const gap = 3 * scale;
  const barW = Math.max(
    3 * scale,
    (width * scale - gap * Math.max(items.length - 1, 0)) / Math.max(items.length, 1)
  );

  ctx.setTextAlignedCenter();
  items.forEach((item, idx) => {
    const g = Math.max(0, item.gain || 0);
    const x = idx * (barW + gap);
    const barH = g > 0 ? Math.max((g / maxGain) * barAreaH, 4 * scale) : 2.5 * scale;
    const y = topPad + (barAreaH - barH);
    const isLatest = idx === items.length - 1;

    const path = new Path();
    path.addRoundedRect(new Rect(x, y, barW, barH), 2.5 * scale, 2.5 * scale);
    ctx.addPath(path);
    ctx.setFillColor(
      g > 0 ? (isLatest ? THEME.positiveText : THEME.accent) : THEME.barMuted
    );
    ctx.fillPath();

    if (showLabels && g > 0 && (items.length <= 14 || isLatest || g === maxGain)) {
      ctx.setFont(Font.boldSystemFont(7.5 * scale));
      ctx.setTextColor(isLatest ? THEME.positiveText : THEME.textSecondary);
      ctx.drawTextInRect(
        `+${g}`,
        new Rect(x - 6 * scale, y - 10 * scale, barW + 12 * scale, 10 * scale)
      );
    }

    if (showLabels && (idx === 0 || idx === items.length - 1)) {
      ctx.setFont(Font.mediumSystemFont(7.5 * scale));
      ctx.setTextColor(THEME.textMuted);
      ctx.drawTextInRect(
        shortDate(item.date),
        new Rect(x - 10 * scale, height * scale - labelH + 1 * scale, barW + 20 * scale, labelH)
      );
    }
  });

  return ctx.getImage();
}

function getPaperList(data) {
  const gainers = Array.isArray(data.recent_gainers) ? data.recent_gainers : [];
  if (gainers.length > 0) {
    return { title: "RECENTLY CITED PAPERS", items: gainers, hasGains: true };
  }
  const top = Array.isArray(data.top_papers) ? data.top_papers : [];
  const since = data.tracking_since ? shortDate(data.tracking_since) : "";
  return { title: since ? `TRACKING SINCE ${since}` : "TOP PAPERS", items: top, hasGains: false };
}

function buildErrorWidget() {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(14, 14, 14, 14);
  const t = w.addText("Google Scholar");
  t.font = Font.boldSystemFont(14);
  t.textColor = THEME.textPrimary;
  w.addSpacer(6);
  const m = w.addText("No data yet. Check Wi-Fi/cellular connection and retry.");
  m.font = Font.regularSystemFont(10.5);
  m.textColor = THEME.textSecondary;
  return w;
}

function buildSmall(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(12, 13, 11, 13);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const head = w.addStack();
  head.centerAlignContent();
  const tag = head.addText("SCHOLAR");
  tag.font = Font.boldSystemFont(9.5);
  tag.textColor = THEME.accent;
  head.addSpacer();
  const upd = head.addText(fmtUpdatedAt(data.updated_at, sourceLabel));
  upd.font = Font.mediumSystemFont(7.8);
  upd.textColor = THEME.textMuted;

  w.addSpacer(4);

  const total = w.addText(fmtNum(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(30);
  total.textColor = THEME.textPrimary;
  total.minimumScaleFactor = 0.7;
  total.lineLimit = 1;

  const pd = pickPrimaryDelta(data.deltas);
  addPill(w, fmtDelta(pd.value, pd.label), typeof pd.value === "number" && pd.value > 0, 9);

  w.addSpacer(6);

  const chartImg = drawDailyGainsChart(data.daily_gains, 130, 28, 10, false);
  if (chartImg) {
    const img = w.addImage(chartImg);
    img.imageSize = new Size(130, 28);
    img.centerAlignImage();
  } else {
    const hint = w.addText(`h ${fmtNum(data.metrics.h_index)} · i10 ${fmtNum(data.metrics.i10_index)}`);
    hint.font = Font.semiboldSystemFont(10);
    hint.textColor = THEME.textSecondary;
  }

  w.addSpacer();

  const { items, hasGains } = getPaperList(data);
  if (hasGains && items.length > 0) {
    const p = items[0];
    const d = fmtPaperDelta(p);
    const foot = w.addText(`${d.text} · ${p.title}`);
    foot.font = Font.semiboldSystemFont(9);
    foot.textColor = THEME.positiveText;
    foot.lineLimit = 1;
  } else {
    const foot = w.addText(`Since ${shortDate(data.tracking_since)} · waiting Δ`);
    foot.font = Font.mediumSystemFont(8.5);
    foot.textColor = THEME.textMuted;
    foot.lineLimit = 1;
  }

  return w;
}

function buildMedium(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(13, 15, 12, 15);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const row = w.addStack();
  row.layoutHorizontally();
  row.topAlignContent();

  const left = row.addStack();
  left.layoutVertically();
  left.size = new Size(124, 0);

  const tag = left.addText("SCHOLAR");
  tag.font = Font.boldSystemFont(9.5);
  tag.textColor = THEME.accent;

  left.addSpacer(2);

  const total = left.addText(fmtNum(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(32);
  total.textColor = THEME.textPrimary;
  total.minimumScaleFactor = 0.7;
  total.lineLimit = 1;

  left.addSpacer(3);

  const d = data.deltas || {};
  const bRow = left.addStack();
  bRow.spacing = 4;
  const vPrev = d.vs_previous ? d.vs_previous.citations : null;
  const v7 = d.last_7d ? d.last_7d.citations : null;
  addPill(bRow, fmtDelta(vPrev, "new"), typeof vPrev === "number" && vPrev > 0, 8.5);
  addPill(bRow, fmtDelta(v7, "7d"), typeof v7 === "number" && v7 > 0, 8.5);

  left.addSpacer(8);

  const idxRow = left.addStack();
  idxRow.spacing = 12;
  const addIdx = (label, val) => {
    const col = idxRow.addStack();
    col.layoutVertically();
    const vt = col.addText(fmtNum(val));
    vt.font = Font.boldSystemFont(13);
    vt.textColor = THEME.textPrimary;
    const lt = col.addText(label);
    lt.font = Font.mediumSystemFont(8.5);
    lt.textColor = THEME.textMuted;
  };
  addIdx("h-index", data.metrics.h_index);
  addIdx("i10", data.metrics.i10_index);

  left.addSpacer();
  const upd = left.addText(fmtUpdatedAt(data.updated_at, sourceLabel));
  upd.font = Font.mediumSystemFont(7.8);
  upd.textColor = THEME.textMuted;
  upd.lineLimit = 1;

  row.addSpacer(10);

  const right = row.addStack();
  right.layoutVertically();

  const chartImg = drawDailyGainsChart(data.daily_gains, 174, 46, 12, true);
  if (chartImg) {
    const cLabel = right.addText("NEW CITATIONS (RECENT DAYS)");
    cLabel.font = Font.boldSystemFont(8);
    cLabel.textColor = THEME.textMuted;
    right.addSpacer(2);
    const img = right.addImage(chartImg);
    img.imageSize = new Size(174, 46);
    right.addSpacer(6);
  }

  const { title, items } = getPaperList(data);
  const pHead = right.addText(title);
  pHead.font = Font.boldSystemFont(8);
  pHead.textColor = THEME.textMuted;
  right.addSpacer(3);

  const showCount = chartImg ? 2 : 4;
  items.slice(0, showCount).forEach((p, idx) => {
    const pRow = right.addStack();
    pRow.centerAlignContent();
    const pd = fmtPaperDelta(p);
    addPill(pRow, pd.text, pd.isGain, 8);
    pRow.addSpacer(5);
    const pt = pRow.addText(p.title || "Untitled");
    pt.font = Font.mediumSystemFont(9.5);
    pt.textColor = THEME.textPrimary;
    pt.lineLimit = 1;
    if (idx < Math.min(items.length, showCount) - 1) right.addSpacer(4);
  });

  return w;
}

function buildLarge(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(16, 16, 14, 16);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const head = w.addStack();
  head.centerAlignContent();
  const tb = head.addStack();
  tb.layoutVertically();
  const tag = tb.addText("GOOGLE SCHOLAR · RECENT GROWTH");
  tag.font = Font.boldSystemFont(9.5);
  tag.textColor = THEME.accent;
  const name = tb.addText((data.author && data.author.name) || "Citations");
  name.font = Font.boldSystemFont(16);
  name.textColor = THEME.textPrimary;
  head.addSpacer();
  const upd = head.addText(fmtUpdatedAt(data.updated_at, sourceLabel));
  upd.font = Font.mediumSystemFont(9);
  upd.textColor = THEME.textMuted;

  w.addSpacer(8);

  const kpi = w.addStack();
  kpi.bottomAlignContent();
  const total = kpi.addText(fmtNum(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(36);
  total.textColor = THEME.textPrimary;
  kpi.addSpacer(10);

  const d = data.deltas || {};
  const pills = kpi.addStack();
  pills.layoutVertically();
  pills.spacing = 4;
  const v7 = d.last_7d ? d.last_7d.citations : null;
  const v30 = d.last_30d ? d.last_30d.citations : null;
  const vPrev = d.vs_previous ? d.vs_previous.citations : null;
  addPill(pills, fmtDelta(vPrev, "new"), typeof vPrev === "number" && vPrev > 0, 9);
  const p2 = pills.addStack();
  p2.spacing = 4;
  addPill(p2, fmtDelta(v7, "7d"), typeof v7 === "number" && v7 > 0, 9);
  addPill(p2, fmtDelta(v30, "30d"), typeof v30 === "number" && v30 > 0, 9);

  kpi.addSpacer();
  const idxs = kpi.addStack();
  idxs.spacing = 12;
  const addIdx = (lbl, val) => {
    const col = idxs.addStack();
    col.layoutVertically();
    const v = col.addText(fmtNum(val));
    v.font = Font.boldSystemFont(15);
    v.textColor = THEME.textPrimary;
    const l = col.addText(lbl);
    l.font = Font.mediumSystemFont(8.5);
    l.textColor = THEME.textMuted;
  };
  addIdx("h-index", data.metrics.h_index);
  addIdx("i10", data.metrics.i10_index);

  w.addSpacer(10);

  const chartImg = drawDailyGainsChart(data.daily_gains, 300, 74, 21, true);
  if (chartImg) {
    const cLabel = w.addText("DAILY NEW CITATIONS");
    cLabel.font = Font.boldSystemFont(9);
    cLabel.textColor = THEME.textMuted;
    w.addSpacer(3);
    const img = w.addImage(chartImg);
    img.imageSize = new Size(300, 74);
    img.centerAlignImage();
  } else {
    const note = w.addText(
      `Baseline recorded on ${shortDate(data.tracking_since)}. Daily new-citation bars & paper deltas will appear on the next update.`
    );
    note.font = Font.regularSystemFont(10.5);
    note.textColor = THEME.textSecondary;
  }

  w.addSpacer(10);
  const div = w.addStack();
  div.size = new Size(0, 1);
  div.backgroundColor = THEME.divider;
  w.addSpacer(8);

  const { title, items } = getPaperList(data);
  const pHead = w.addText(title);
  pHead.font = Font.boldSystemFont(9);
  pHead.textColor = THEME.textMuted;
  w.addSpacer(5);

  items.slice(0, 5).forEach((p, idx) => {
    const pRow = w.addStack();
    pRow.centerAlignContent();
    const pd = fmtPaperDelta(p);
    addPill(pRow, pd.text, pd.isGain, 8.5);
    pRow.addSpacer(7);

    const textCol = pRow.addStack();
    textCol.layoutVertically();
    const pt = textCol.addText(p.title || "Untitled");
    pt.font = Font.mediumSystemFont(10.5);
    pt.textColor = THEME.textPrimary;
    pt.lineLimit = 1;
    const subParts = [];
    if (p.year) subParts.push(String(p.year));
    if (typeof p.citations === "number") subParts.push(`${fmtNum(p.citations)} total`);
    if (subParts.length) {
      const sub = textCol.addText(subParts.join(" · "));
      sub.font = Font.regularSystemFont(8.5);
      sub.textColor = THEME.textMuted;
    }

    if (idx < Math.min(items.length, 5) - 1) w.addSpacer(6);
  });

  w.addSpacer();
  return w;
}

async function main() {
  const { data, sourceLabel } = await loadBestData(args.widgetParameter);
  if (!data) {
    const empty = buildErrorWidget();
    if (config.runsInWidget) Script.setWidget(empty);
    else await empty.presentMedium();
    Script.complete();
    return;
  }

  const family = config.widgetFamily || "medium";
  const widget =
    family === "small"
      ? buildSmall(data, sourceLabel)
      : family === "large"
      ? buildLarge(data, sourceLabel)
      : buildMedium(data, sourceLabel);

  if (config.runsInWidget) Script.setWidget(widget);
  else await widget.presentMedium();
  Script.complete();
}

await main();
