// Google Scholar Recent Citation Increments Widget for iPhone Scriptable
// Source repo: https://github.com/jacklxc/widget-creator
//
// Shows ONLY what matters:
//   - Total Citations + h-index + i10-index + net new citations in your chosen window (default: 30 days / 1m)
//   - WHICH specific papers gained citations in that window (pure increments, NO cumulative noise)
//   - Papers without prior history use their FIRST recorded snapshot as baseline (never 0)
//   - Daily new-citation bars matching your chosen window
//
// Direct iPhone fetch (6h throttled) persists compact history in iCloud `Scriptable/scholar.json`.
// Respects CAPTCHA/rate-limits: never bypasses, backs off 12h, falls back to iCloud/GitHub/cache.
//
// Widget Parameter (optional, combine with "|"):
//   - Empty: 30-day (1 month) window + auto direct fetch (>6h stale)
//   - "30" / "30d" / "1m" / "14d" / "7d": set custom lookback window in days (1–120)
//   - "refresh": force one direct fetch now
//   - "icloud": read only iCloud `Scriptable/scholar.json` (no network)
//   - "no-direct": skip direct Scholar fetch, use GitHub/iCloud only
//   - "https://...": override fallback remote JSON URL
//   Examples: "14", "30d", "7d|refresh", "14d|icloud"

const DEFAULT_SCHOLAR_ID = "DfYeDPwAAAAJ";
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_DATA_URL =
  "https://raw.githubusercontent.com/jacklxc/widget-creator/main/data/scholar.json";
const ICLOUD_FILENAME = "scholar.json";
const CACHE_FILENAME = "google-scholar-widget-cache.json";
const META_FILENAME = "google-scholar-widget-meta.json";

const DIRECT_REFRESH_MS = 6 * 60 * 60 * 1000; // 6 hours
const BLOCK_BACKOFF_MS = 12 * 60 * 60 * 1000; // 12 hours after block/captcha
const MAX_HISTORY_DAYS = 120;
const MAX_DAILY_GAINS = 60;
const MAX_PAPER_SNAPSHOT_DAYS = 120;
const MAX_TOP_PAPERS = 8;
const MAX_RECENT_GAINERS = 15;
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
  positiveBg: Color.dynamic(new Color("#16A34A", 0.14), new Color("#22C55E", 0.22)),
  positiveText: Color.dynamic(new Color("#15803D"), new Color("#4ADE80")),
  neutralBg: Color.dynamic(new Color("#64748B", 0.11), new Color("#94A3B8", 0.16)),
  neutralText: Color.dynamic(new Color("#475569"), new Color("#CBD5E1")),
  divider: Color.dynamic(new Color("#0F172A", 0.08), new Color("#FFFFFF", 0.09)),
};

// ---------------- Parameter Parsing ----------------

function parseWidgetParams(raw) {
  let windowDays = DEFAULT_WINDOW_DAYS;
  let mode = "auto"; // "auto" | "refresh" | "icloud" | "no-direct"
  let remoteUrl = DEFAULT_DATA_URL;

  const parts = String(raw || "")
    .split(/[|,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    const low = part.toLowerCase();
    const dayMatch = low.match(/^(\d{1,3})d?$/);
    const monMatch = low.match(/^(\d{1,2})m$/);
    if (dayMatch) {
      const n = parseInt(dayMatch[1], 10);
      if (n >= 1 && n <= 120) windowDays = n;
    } else if (monMatch) {
      const m = parseInt(monMatch[1], 10);
      if (m >= 1 && m <= 4) windowDays = m * 30;
    } else if (["refresh", "icloud", "no-direct"].includes(low)) {
      mode = low;
    } else if (/^https?:\/\//i.test(part)) {
      remoteUrl = part;
    }
  }
  return { windowDays, mode, remoteUrl };
}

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
      url = href.startsWith("http")
        ? href
        : `https://scholar.google.com${href.startsWith("/") ? "" : "/"}${href}`;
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

function diffDays(startIso, endIso) {
  const a = Date.parse(`${startIso}T00:00:00Z`);
  const b = Date.parse(`${endIso}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / (24 * 60 * 60 * 1000)));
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

/**
 * Dynamically compute per-paper and total citation increments for ANY windowDays
 * directly from history + paper_history.
 */
function computeWindowSummary(data, windowDays) {
  const history = Array.isArray(data.history) ? data.history : [];
  const latest = history.length ? history[history.length - 1] : null;
  const todayIso = latest ? latest.date : isoDateUTC(new Date());
  const targetIso = shiftIsoDate(todayIso, -windowDays);

  let baselineEntry = baselineOnOrBefore(history, targetIso);
  let isPartialWindow = false;
  if (!baselineEntry && history.length >= 2) {
    baselineEntry = history[0];
    isPartialWindow = true;
  }

  const baselineIso = baselineEntry ? baselineEntry.date : null;
  const actualDays = baselineIso ? diffDays(baselineIso, todayIso) : 0;
  const totalGain = baselineEntry && latest ? latest.citations - baselineEntry.citations : null;

  const paperHistory = data.paper_history && typeof data.paper_history === "object" ? data.paper_history : {};
  const gainers = [];

  if (baselineIso) {
    for (const [, rec] of Object.entries(paperHistory)) {
      if (!rec || !rec.snapshots) continue;
      const snaps = rec.snapshots;
      const sDates = Object.keys(snaps).sort();
      if (!sDates.length) continue;
      const curCit = snaps[sDates[sDates.length - 1]];
      // Never use 0 as baseline: use snapshot at/before window start,
      // or the paper's earliest recorded snapshot if it had no earlier history.
      const baseAtWindow = countOnOrBefore(snaps, baselineIso);
      const baseCit = baseAtWindow !== null ? baseAtWindow : snaps[sDates[0]];
      const gain = curCit - baseCit;
      if (gain > 0) {
        gainers.push({
          title: rec.title || "Untitled",
          gain,
        });
      }
    }
  }

  gainers.sort((a, b) => (b.gain - a.gain) || a.title.localeCompare(b.title));

  // Daily bars filtered to the selected window (capped to reasonable display)
  const cutoffIso = shiftIsoDate(todayIso, -windowDays);
  const dailyGains = (Array.isArray(data.daily_gains) ? data.daily_gains : []).filter(
    (g) => g.date > cutoffIso
  );

  const fmtWin = (d) => (d === 30 ? "1m" : `${d}d`);
  const label = !baselineIso
    ? fmtWin(windowDays)
    : isPartialWindow
    ? `${actualDays}d`
    : fmtWin(windowDays);

  const sectionTitle = !baselineIso
    ? `NEW BY PAPER (${fmtWin(windowDays).toUpperCase()})`
    : isPartialWindow
    ? `NEW SINCE ${shortDate(baselineIso)} (${actualDays}D / GOAL ${fmtWin(windowDays).toUpperCase()})`
    : `NEW BY PAPER (LAST ${fmtWin(windowDays).toUpperCase()})`;

  return {
    windowDays,
    actualDays,
    baselineIso,
    isPartialWindow,
    label,
    sectionTitle,
    totalGain,
    gainers,
    dailyGains,
  };
}

function mergeSnapshot(existing, snapshot, nowDate = new Date()) {
  const todayIso = isoDateUTC(nowDate);
  const updatedAt = nowDate.toISOString().replace(/\.\d{3}Z$/, "Z");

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
      (p.delta_since_start || 0) > 0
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

async function loadBestData({ mode, remoteUrl }) {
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

function fmtGain(n, suffix) {
  if (typeof n !== "number" || !isFinite(n)) return suffix ? `— ${suffix}` : "—";
  const sign = n > 0 ? "+" : "";
  return suffix ? `${sign}${fmtNum(n)} ${suffix}` : `${sign}${fmtNum(n)}`;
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
  const labelH = showLabels ? 12 * scale : 2 * scale;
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
    ctx.setFillColor(g > 0 ? (isLatest ? THEME.positiveText : THEME.accent) : THEME.barMuted);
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

function addGainRows(parent, gainers, limit, fontSize, spacing, emptyText) {
  const shown = gainers.slice(0, limit);
  if (!shown.length) {
    const msg = parent.addText(emptyText);
    msg.font = Font.regularSystemFont(Math.max(fontSize - 0.5, 9));
    msg.textColor = THEME.textMuted;
    return;
  }

  shown.forEach((p, idx) => {
    const row = parent.addStack();
    row.centerAlignContent();
    addPill(row, `+${p.gain}`, true, Math.max(fontSize - 1, 8));
    row.addSpacer(6);

    const title = row.addText(p.title);
    title.font = Font.mediumSystemFont(fontSize);
    title.textColor = THEME.textPrimary;
    title.lineLimit = 1;

    if (idx < shown.length - 1) parent.addSpacer(spacing);
  });
}

function buildErrorWidget() {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(14, 14, 14, 14);
  const t = w.addText("Google Scholar");
  t.font = Font.boldSystemFont(14);
  t.textColor = THEME.textPrimary;
  w.addSpacer(6);
  const m = w.addText("No data yet. Check network and retry.");
  m.font = Font.regularSystemFont(10.5);
  m.textColor = THEME.textSecondary;
  return w;
}

function buildSmall(data, win, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(12, 13, 11, 13);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const head = w.addStack();
  head.centerAlignContent();
  const tag = head.addText(`SCHOLAR`);
  tag.font = Font.boldSystemFont(9.5);
  tag.textColor = THEME.accent;
  head.addSpacer();
  const upd = head.addText(fmtUpdatedAt(data.updated_at, sourceLabel));
  upd.font = Font.mediumSystemFont(7.5);
  upd.textColor = THEME.textMuted;

  w.addSpacer(4);

  const total = w.addText(fmtNum(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(28);
  total.textColor = THEME.textPrimary;
  total.minimumScaleFactor = 0.7;
  total.lineLimit = 1;

  w.addSpacer(2);
  const subKpi = w.addStack();
  subKpi.centerAlignContent();
  addPill(subKpi, fmtGain(win.totalGain, win.label), typeof win.totalGain === "number" && win.totalGain > 0, 8.5);
  subKpi.addSpacer();
  const hiTxt = subKpi.addText(`h ${fmtNum(data.metrics.h_index)} · i10 ${fmtNum(data.metrics.i10_index)}`);
  hiTxt.font = Font.semiboldSystemFont(8.5);
  hiTxt.textColor = THEME.textSecondary;
  hiTxt.lineLimit = 1;

  w.addSpacer(7);

  const emptyTxt = win.baselineIso ? `No new in ${win.label}` : `Tracking since ${shortDate(data.tracking_since)}`;
  addGainRows(w, win.gainers, 2, 9.5, 4, emptyTxt);

  w.addSpacer();
  return w;
}

function buildMedium(data, win, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(13, 15, 12, 15);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const row = w.addStack();
  row.layoutHorizontally();
  row.topAlignContent();

  // Left: ONLY Total Citations, h-index, and window net gain
  const left = row.addStack();
  left.layoutVertically();
  left.size = new Size(116, 0);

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
  addPill(left, fmtGain(win.totalGain, win.label), typeof win.totalGain === "number" && win.totalGain > 0, 9);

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
  addIdx("i10-index", data.metrics.i10_index);

  left.addSpacer();
  const upd = left.addText(fmtUpdatedAt(data.updated_at, sourceLabel));
  upd.font = Font.mediumSystemFont(7.8);
  upd.textColor = THEME.textMuted;
  upd.lineLimit = 1;

  row.addSpacer(10);

  // Right: Pure per-paper increments for chosen window
  const right = row.addStack();
  right.layoutVertically();

  const pHead = right.addText(win.sectionTitle);
  pHead.font = Font.boldSystemFont(8);
  pHead.textColor = THEME.textMuted;
  right.addSpacer(5);

  const emptyTxt = win.baselineIso
    ? `No paper gained citations in last ${win.label}.`
    : `Baseline saved ${shortDate(data.tracking_since)}.\nNew paper gains appear on next update.`;
  addGainRows(right, win.gainers, 5, 9.8, 5, emptyTxt);

  return w;
}

function buildLarge(data, win, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(16, 16, 14, 16);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const head = w.addStack();
  head.centerAlignContent();
  const tb = head.addStack();
  tb.layoutVertically();
  const tag = tb.addText(`GOOGLE SCHOLAR · LAST ${win.windowDays === 30 ? "1 MONTH" : `${win.windowDays} DAYS`}`);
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
  addPill(kpi, fmtGain(win.totalGain, win.label), typeof win.totalGain === "number" && win.totalGain > 0, 10);
  kpi.addSpacer();

  const idxs = kpi.addStack();
  idxs.spacing = 14;
  const addIdx = (lbl, val) => {
    const col = idxs.addStack();
    col.layoutVertically();
    const v = col.addText(fmtNum(val));
    v.font = Font.boldSystemFont(18);
    v.textColor = THEME.textPrimary;
    const l = col.addText(lbl);
    l.font = Font.mediumSystemFont(9);
    l.textColor = THEME.textMuted;
  };
  addIdx("h-index", data.metrics.h_index);
  addIdx("i10-index", data.metrics.i10_index);

  w.addSpacer(10);

  const maxBars = Math.min(Math.max(win.windowDays, 7), 30);
  const chartImg = drawDailyGainsChart(win.dailyGains, 300, 56, maxBars, true);
  if (chartImg) {
    const cLabel = w.addText(`DAILY NEW CITATIONS (${win.label.toUpperCase()})`);
    cLabel.font = Font.boldSystemFont(8.5);
    cLabel.textColor = THEME.textMuted;
    w.addSpacer(2);
    const img = w.addImage(chartImg);
    img.imageSize = new Size(300, 56);
    img.centerAlignImage();
    w.addSpacer(8);
  }

  const div = w.addStack();
  div.size = new Size(0, 1);
  div.backgroundColor = THEME.divider;
  w.addSpacer(8);

  const pHead = w.addText(win.sectionTitle);
  pHead.font = Font.boldSystemFont(9);
  pHead.textColor = THEME.textMuted;
  w.addSpacer(6);

  const emptyTxt = win.baselineIso
    ? `No paper gained citations in this ${win.label} window.`
    : `Baseline saved ${shortDate(data.tracking_since)}.\nPer-paper citation increments will show here once new citations arrive.`;
  addGainRows(w, win.gainers, 8, 10.5, 6, emptyTxt);

  w.addSpacer();
  return w;
}

async function main() {
  const params = parseWidgetParams(args.widgetParameter);
  const { data, sourceLabel } = await loadBestData(params);
  if (!data) {
    const empty = buildErrorWidget();
    if (config.runsInWidget) Script.setWidget(empty);
    else await empty.presentMedium();
    Script.complete();
    return;
  }

  const win = computeWindowSummary(data, params.windowDays);
  const family = config.widgetFamily || "medium";
  const widget =
    family === "small"
      ? buildSmall(data, win, sourceLabel)
      : family === "large"
      ? buildLarge(data, win, sourceLabel)
      : buildMedium(data, win, sourceLabel);

  if (config.runsInWidget) Script.setWidget(widget);
  else await widget.presentMedium();
  Script.complete();
}

await main();
