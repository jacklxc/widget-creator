// Google Scholar Recent Citation Growth Widget for iPhone Scriptable
// Source repo: https://github.com/jacklxc/widget-creator
//
// Focuses on SHORT-TERM new citation growth and which specific papers gained citations.
// Automatically compares remote GitHub JSON and local iCloud `scholar.json`, picking the newest!
//
// Widget Parameter (optional):
//   - Empty: compares default GitHub Raw URL and iCloud `scholar.json`
//   - "icloud": reads only iCloud `Scriptable/scholar.json`
//   - "https://...": overrides the remote JSON URL

const DEFAULT_DATA_URL =
  "https://raw.githubusercontent.com/jacklxc/widget-creator/main/data/scholar.json";
const ICLOUD_FILENAME = "scholar.json";
const CACHE_FILENAME = "google-scholar-widget-cache.json";
const REQUEST_TIMEOUT = 10;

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

function makeBackgroundGradient() {
  const grad = new LinearGradient();
  grad.colors = [THEME.bgTop, THEME.bgBottom];
  grad.locations = [0, 1];
  grad.startPoint = new Point(0, 0);
  grad.endPoint = new Point(0, 1);
  return grad;
}

function readCache() {
  try {
    const fm = FileManager.local();
    const path = fm.joinPath(fm.documentsDirectory(), CACHE_FILENAME);
    if (!fm.fileExists(path)) return null;
    return JSON.parse(fm.readString(path));
  } catch (_) {
    return null;
  }
}

function writeCache(data) {
  try {
    const fm = FileManager.local();
    fm.writeString(fm.joinPath(fm.documentsDirectory(), CACHE_FILENAME), JSON.stringify(data));
  } catch (_) {}
}

async function readICloudData() {
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), ICLOUD_FILENAME);
    if (!fm.fileExists(path)) return null;
    if (!fm.isFileDownloaded(path)) await fm.downloadFileFromiCloud(path);
    const parsed = JSON.parse(fm.readString(path));
    return parsed && parsed.metrics ? parsed : null;
  } catch (_) {
    return null;
  }
}

async function fetchRemoteData(url) {
  try {
    const req = new Request(url);
    req.timeoutInterval = REQUEST_TIMEOUT;
    const parsed = await req.loadJSON();
    return parsed && parsed.metrics ? parsed : null;
  } catch (_) {
    return null;
  }
}

function timestampMs(data) {
  if (!data || !data.updated_at) return 0;
  const ms = Date.parse(data.updated_at);
  return isNaN(ms) ? 0 : ms;
}

async function loadBestData(paramRaw) {
  const param = (paramRaw || "").trim();
  if (param.toLowerCase() === "icloud") {
    const ic = await readICloudData();
    if (ic) {
      writeCache(ic);
      return { data: ic, sourceLabel: "iCloud" };
    }
    const cached = readCache();
    return cached ? { data: cached, sourceLabel: "cached" } : { data: null, sourceLabel: "none" };
  }

  const url = /^https?:\/\//i.test(param) ? param : DEFAULT_DATA_URL;
  const [remote, icloud] = await Promise.all([fetchRemoteData(url), readICloudData()]);

  let chosen = null;
  let sourceLabel = "none";
  if (remote && icloud) {
    if (timestampMs(icloud) >= timestampMs(remote)) {
      chosen = icloud;
      sourceLabel = "iCloud";
    } else {
      chosen = remote;
      sourceLabel = "GitHub";
    }
  } else if (icloud) {
    chosen = icloud;
    sourceLabel = "iCloud";
  } else if (remote) {
    chosen = remote;
    sourceLabel = "GitHub";
  }

  if (chosen) {
    writeCache(chosen);
    return { data: chosen, sourceLabel };
  }
  const cached = readCache();
  return cached ? { data: cached, sourceLabel: "cached" } : { data: null, sourceLabel: "none" };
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
  const title = since ? `TRACKING SINCE ${since}` : "TOP PAPERS";
  return { title, items: top, hasGains: false };
}

function buildErrorWidget() {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(14, 14, 14, 14);
  const t = w.addText("Google Scholar");
  t.font = Font.boldSystemFont(14);
  t.textColor = THEME.textPrimary;
  w.addSpacer(6);
  const m = w.addText("No data found. Check network or run fetch_scholar.py --sync-icloud.");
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
  upd.font = Font.mediumSystemFont(8);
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

  // Left: Total + short-term deltas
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
  upd.font = Font.mediumSystemFont(8);
  upd.textColor = THEME.textMuted;

  row.addSpacer(10);

  // Right: Recent daily gains chart + top gaining papers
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
  upd.font = Font.mediumSystemFont(9.5);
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
