// Google Scholar Citation Tracker Widget for iPhone Scriptable
// Source repo: https://github.com/jacklxc/widget-creator
//
// Widget Parameter (optional):
//   - Empty: uses DEFAULT_DATA_URL and smart default chart mode
//   - "yearly" or "history": chooses chart mode (bar chart by year vs trend line)
//   - "https://...": overrides the JSON URL
//   - "https://...|yearly": overrides both JSON URL and chart mode

const DEFAULT_DATA_URL =
  "https://raw.githubusercontent.com/jacklxc/widget-creator/main/data/scholar.json";
const CACHE_FILENAME = "google-scholar-widget-cache.json";
const REQUEST_TIMEOUT = 10;

// Dynamic iOS-native colors (Light / Dark)
const THEME = {
  bgTop: Color.dynamic(new Color("#FFFFFF"), new Color("#111318")),
  bgBottom: Color.dynamic(new Color("#F4F6FA"), new Color("#181C24")),
  textPrimary: Color.dynamic(new Color("#0F172A"), new Color("#F8FAFC")),
  textSecondary: Color.dynamic(new Color("#475569"), new Color("#94A3B8")),
  textMuted: Color.dynamic(new Color("#64748B"), new Color("#64748B")),
  accent: Color.dynamic(new Color("#2563EB"), new Color("#60A5FA")),
  accentSoft: Color.dynamic(
    new Color("#2563EB", 0.14),
    new Color("#60A5FA", 0.22)
  ),
  barMuted: Color.dynamic(new Color("#CBD5E1"), new Color("#334155")),
  positiveBg: Color.dynamic(
    new Color("#16A34A", 0.12),
    new Color("#22C55E", 0.2)
  ),
  positiveText: Color.dynamic(new Color("#15803D"), new Color("#4ADE80")),
  neutralBg: Color.dynamic(
    new Color("#64748B", 0.12),
    new Color("#94A3B8", 0.18)
  ),
  neutralText: Color.dynamic(new Color("#475569"), new Color("#CBD5E1")),
  divider: Color.dynamic(
    new Color("#0F172A", 0.08),
    new Color("#FFFFFF", 0.1)
  ),
};

function parseWidgetParameter(raw) {
  const value = (raw || "").trim();
  let url = DEFAULT_DATA_URL;
  let chartMode = "auto"; // "auto" | "yearly" | "history"

  if (!value) return { url, chartMode };

  const parts = value.split("|").map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^https?:\/\//i.test(part)) {
      url = part;
    } else if (["auto", "yearly", "history"].includes(part.toLowerCase())) {
      chartMode = part.toLowerCase();
    }
  }
  return { url, chartMode };
}

function getCachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILENAME);
}

function readCache() {
  try {
    const fm = FileManager.local();
    const path = getCachePath();
    if (!fm.fileExists(path)) return null;
    const raw = fm.readString(path);
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function writeCache(data) {
  try {
    const fm = FileManager.local();
    fm.writeString(getCachePath(), JSON.stringify(data));
  } catch (_) {
    // Ignore cache write errors
  }
}

async function loadData(url) {
  try {
    const req = new Request(url);
    req.timeoutInterval = REQUEST_TIMEOUT;
    const data = await req.loadJSON();
    if (data && data.metrics && typeof data.metrics.citations === "number") {
      writeCache(data);
      return { data, isCached: false };
    }
  } catch (err) {
    console.log(`Fetch failed, trying cache: ${err}`);
  }
  const cached = readCache();
  if (cached) {
    return { data: cached, isCached: true };
  }
  return { data: null, isCached: false };
}

function formatNumber(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  return n.toLocaleString("en-US");
}

function formatDelta(n, suffix) {
  if (typeof n !== "number" || !isFinite(n)) return `— ${suffix}`;
  const sign = n > 0 ? "+" : "";
  return `${sign}${formatNumber(n)} ${suffix}`;
}

function pickPrimaryDelta(deltas) {
  const d = deltas || {};
  if (d.last_7d && typeof d.last_7d.citations === "number") {
    return { value: d.last_7d.citations, label: "7d" };
  }
  if (d.vs_previous && typeof d.vs_previous.citations === "number") {
    return { value: d.vs_previous.citations, label: "prev" };
  }
  if (d.last_30d && typeof d.last_30d.citations === "number") {
    return { value: d.last_30d.citations, label: "30d" };
  }
  return { value: null, label: "7d" };
}

function formatUpdatedAt(isoString, isCached) {
  if (!isoString) return isCached ? "Cached" : "";
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return isCached ? "Cached" : "";
  const now = new Date();
  const diffMin = Math.floor((now - date) / 60000);
  let text = "";
  if (diffMin < 1) text = "Just now";
  else if (diffMin < 60) text = `${diffMin}m ago`;
  else if (diffMin < 1440) text = `${Math.floor(diffMin / 60)}h ago`;
  else {
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    text = `${mm}/${dd}`;
  }
  return isCached ? `${text} · cached` : text;
}

function makeBackgroundGradient() {
  const grad = new LinearGradient();
  grad.colors = [THEME.bgTop, THEME.bgBottom];
  grad.locations = [0, 1];
  grad.startPoint = new Point(0, 0);
  grad.endPoint = new Point(0, 1);
  return grad;
}

function addDeltaBadge(parent, value, label, fontSize = 10) {
  const pill = parent.addStack();
  pill.cornerRadius = 6;
  pill.setPadding(2, 6, 2, 6);
  const isPositive = typeof value === "number" && value > 0;
  pill.backgroundColor = isPositive ? THEME.positiveBg : THEME.neutralBg;

  const txt = pill.addText(formatDelta(value, label));
  txt.font = Font.semiboldSystemFont(fontSize);
  txt.textColor = isPositive ? THEME.positiveText : THEME.neutralText;
  txt.lineLimit = 1;
  return pill;
}

function drawSparkline(history, width, height) {
  const scale = 2;
  const ctx = new DrawContext();
  ctx.size = new Size(width * scale, height * scale);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const points = (history || [])
    .slice(-90)
    .map((h) => h.citations)
    .filter((v) => typeof v === "number");

  if (points.length < 2) {
    return null;
  }

  const minVal = Math.min(...points);
  const maxVal = Math.max(...points);
  const span = Math.max(maxVal - minVal, 1);
  const padX = 4 * scale;
  const padTop = 6 * scale;
  const padBottom = 4 * scale;
  const drawW = width * scale - padX * 2;
  const drawH = height * scale - padTop - padBottom;

  const coords = points.map((v, i) => {
    const x = padX + (i / (points.length - 1)) * drawW;
    const y = padTop + drawH - ((v - minVal) / span) * drawH;
    return new Point(x, y);
  });

  // Soft filled area under the curve
  const fillPath = new Path();
  fillPath.move(new Point(coords[0].x, height * scale - padBottom));
  for (const p of coords) fillPath.addLine(p);
  fillPath.addLine(new Point(coords[coords.length - 1].x, height * scale - padBottom));
  fillPath.closeSubpath();
  ctx.addPath(fillPath);
  ctx.setFillColor(THEME.accentSoft);
  ctx.fillPath();

  // Trend line
  const linePath = new Path();
  linePath.move(coords[0]);
  for (let i = 1; i < coords.length; i++) {
    linePath.addLine(coords[i]);
  }
  ctx.addPath(linePath);
  ctx.setStrokeColor(THEME.accent);
  ctx.setLineWidth(2.2 * scale);
  ctx.strokePath();

  // Latest dot
  const last = coords[coords.length - 1];
  const r = 3.2 * scale;
  ctx.setFillColor(THEME.accent);
  ctx.fillEllipse(new Rect(last.x - r, last.y - r, r * 2, r * 2));

  return ctx.getImage();
}

function drawYearlyBarChart(citationsByYear, width, height, showLabels) {
  const scale = 2;
  const ctx = new DrawContext();
  ctx.size = new Size(width * scale, height * scale);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const items = (citationsByYear || []).slice(-7);
  if (!items.length) return null;

  const maxCount = Math.max(...items.map((x) => x.count || 0), 1);
  const labelH = showLabels ? 14 * scale : 2 * scale;
  const topPad = 6 * scale;
  const barAreaH = height * scale - labelH - topPad;
  const gap = 5 * scale;
  const barW = (width * scale - gap * (items.length - 1)) / items.length;

  ctx.setFont(Font.mediumSystemFont(8.5 * scale));
  ctx.setTextAlignedCenter();

  items.forEach((item, idx) => {
    const count = item.count || 0;
    const x = idx * (barW + gap);
    const barH = Math.max((count / maxCount) * barAreaH, 3 * scale);
    const y = topPad + (barAreaH - barH);
    const isLatest = idx === items.length - 1;

    const rect = new Rect(x, y, barW, barH);
    const path = new Path();
    path.addRoundedRect(rect, 3 * scale, 3 * scale);
    ctx.addPath(path);
    ctx.setFillColor(isLatest ? THEME.accent : THEME.barMuted);
    ctx.fillPath();

    if (showLabels) {
      const yearStr = String(item.year || "").slice(-2);
      ctx.setTextColor(isLatest ? THEME.textPrimary : THEME.textMuted);
      ctx.drawTextInRect(
        yearStr,
        new Rect(x - 2 * scale, height * scale - labelH + 2 * scale, barW + 4 * scale, labelH)
      );
    }
  });

  return ctx.getImage();
}

function chooseChart(data, chartMode, preferYearly, width, height, showLabels) {
  const hasHistory = Array.isArray(data.history) && data.history.length >= 2;
  const hasYearly =
    Array.isArray(data.citations_by_year) && data.citations_by_year.length > 0;

  let mode = chartMode;
  if (mode === "auto") {
    mode = preferYearly && hasYearly ? "yearly" : hasHistory ? "history" : "yearly";
  }

  if (mode === "yearly" && hasYearly) {
    return {
      title: "Citations / Year",
      image: drawYearlyBarChart(data.citations_by_year, width, height, showLabels),
    };
  }
  if (mode === "history" && hasHistory) {
    return {
      title: "Citation Trend",
      image: drawSparkline(data.history, width, height),
    };
  }
  if (hasYearly) {
    return {
      title: "Citations / Year",
      image: drawYearlyBarChart(data.citations_by_year, width, height, showLabels),
    };
  }
  if (hasHistory) {
    return {
      title: "Citation Trend",
      image: drawSparkline(data.history, width, height),
    };
  }
  return { title: "", image: null };
}

function addMetricCell(parent, label, value, valueSize = 13) {
  const stack = parent.addStack();
  stack.layoutVertically();
  const v = stack.addText(formatNumber(value));
  v.font = Font.boldSystemFont(valueSize);
  v.textColor = THEME.textPrimary;
  const l = stack.addText(label);
  l.font = Font.mediumSystemFont(9);
  l.textColor = THEME.textMuted;
}

function buildErrorWidget(url) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(14, 14, 14, 14);
  const title = w.addText("Scholar Widget");
  title.font = Font.boldSystemFont(14);
  title.textColor = THEME.textPrimary;
  w.addSpacer(6);
  const msg = w.addText("No data loaded yet. Check your JSON URL or network connection.");
  msg.font = Font.regularSystemFont(11);
  msg.textColor = THEME.textSecondary;
  w.addSpacer(6);
  const hint = w.addText(url);
  hint.font = Font.regularSystemFont(9);
  hint.textColor = THEME.textMuted;
  hint.lineLimit = 2;
  return w;
}

function buildSmallWidget(data, isCached, chartMode) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(12, 13, 12, 13);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const header = w.addStack();
  header.centerAlignContent();
  const title = header.addText("SCHOLAR");
  title.font = Font.boldSystemFont(10);
  title.textColor = THEME.accent;
  header.addSpacer();
  const updated = header.addText(formatUpdatedAt(data.updated_at, isCached));
  updated.font = Font.mediumSystemFont(8.5);
  updated.textColor = THEME.textMuted;

  w.addSpacer(4);

  const total = w.addText(formatNumber(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(30);
  total.textColor = THEME.textPrimary;
  total.minimumScaleFactor = 0.7;
  total.lineLimit = 1;

  const primaryDelta = pickPrimaryDelta(data.deltas);
  addDeltaBadge(w, primaryDelta.value, primaryDelta.label, 9.5);

  w.addSpacer(6);

  const chart = chooseChart(data, chartMode, false, 130, 32, false);
  if (chart.image) {
    const img = w.addImage(chart.image);
    img.imageSize = new Size(130, 32);
    img.centerAlignImage();
  }

  w.addSpacer();

  const footer = w.addStack();
  footer.centerAlignContent();
  const hTxt = footer.addText(`h ${formatNumber(data.metrics.h_index)}`);
  hTxt.font = Font.semiboldSystemFont(10.5);
  hTxt.textColor = THEME.textSecondary;
  footer.addSpacer(10);
  const i10Txt = footer.addText(`i10 ${formatNumber(data.metrics.i10_index)}`);
  i10Txt.font = Font.semiboldSystemFont(10.5);
  i10Txt.textColor = THEME.textSecondary;
  footer.addSpacer();

  return w;
}

function buildMediumWidget(data, isCached, chartMode) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(14, 15, 13, 15);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  const row = w.addStack();
  row.layoutHorizontally();
  row.topAlignContent();

  // Left column: core citation metrics + deltas
  const left = row.addStack();
  left.layoutVertically();
  left.size = new Size(148, 0);

  const tag = left.addText("GOOGLE SCHOLAR");
  tag.font = Font.boldSystemFont(9.5);
  tag.textColor = THEME.accent;

  const name = left.addText((data.author && data.author.name) || "Citations");
  name.font = Font.mediumSystemFont(11);
  name.textColor = THEME.textSecondary;
  name.lineLimit = 1;

  left.addSpacer(3);

  const total = left.addText(formatNumber(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(32);
  total.textColor = THEME.textPrimary;
  total.minimumScaleFactor = 0.7;
  total.lineLimit = 1;

  left.addSpacer(3);

  const badges = left.addStack();
  badges.spacing = 4;
  addDeltaBadge(
    badges,
    data.deltas && data.deltas.last_7d ? data.deltas.last_7d.citations : null,
    "7d",
    9
  );
  addDeltaBadge(
    badges,
    data.deltas && data.deltas.last_30d ? data.deltas.last_30d.citations : null,
    "30d",
    9
  );

  left.addSpacer(8);

  const metricsRow = left.addStack();
  metricsRow.spacing = 14;
  addMetricCell(metricsRow, "h-index", data.metrics.h_index, 13);
  addMetricCell(metricsRow, "i10-index", data.metrics.i10_index, 13);
  if (typeof data.metrics.citations_5y === "number") {
    addMetricCell(metricsRow, "5y", data.metrics.citations_5y, 13);
  }

  row.addSpacer(10);

  // Right column: chart + updated timestamp
  const right = row.addStack();
  right.layoutVertically();

  const chartHeader = right.addStack();
  chartHeader.centerAlignContent();
  const chart = chooseChart(data, chartMode, true, 146, 86, true);
  const cTitle = chartHeader.addText(chart.title || "Overview");
  cTitle.font = Font.semiboldSystemFont(10);
  cTitle.textColor = THEME.textSecondary;
  chartHeader.addSpacer();
  const updated = chartHeader.addText(formatUpdatedAt(data.updated_at, isCached));
  updated.font = Font.mediumSystemFont(8.5);
  updated.textColor = THEME.textMuted;

  right.addSpacer(4);

  if (chart.image) {
    const img = right.addImage(chart.image);
    img.imageSize = new Size(146, 86);
  } else {
    const empty = right.addText("Add more snapshots to display trends.");
    empty.font = Font.regularSystemFont(10);
    empty.textColor = THEME.textMuted;
  }

  right.addSpacer(4);

  if (Array.isArray(data.top_papers) && data.top_papers.length > 0) {
    const top = data.top_papers[0];
    const tp = right.addText(`Top: ${top.citations} · ${top.title}`);
    tp.font = Font.regularSystemFont(9);
    tp.textColor = THEME.textMuted;
    tp.lineLimit = 1;
  }

  return w;
}

function buildLargeWidget(data, isCached, chartMode) {
  const w = new ListWidget();
  w.backgroundGradient = makeBackgroundGradient();
  w.setPadding(16, 16, 14, 16);
  w.url = data.author && data.author.profile_url ? data.author.profile_url : null;

  // Header
  const header = w.addStack();
  header.centerAlignContent();
  const titleBlock = header.addStack();
  titleBlock.layoutVertically();
  const tag = titleBlock.addText("GOOGLE SCHOLAR");
  tag.font = Font.boldSystemFont(10);
  tag.textColor = THEME.accent;
  const name = titleBlock.addText((data.author && data.author.name) || "Citations");
  name.font = Font.boldSystemFont(16);
  name.textColor = THEME.textPrimary;
  name.lineLimit = 1;
  header.addSpacer();
  const updated = header.addText(formatUpdatedAt(data.updated_at, isCached));
  updated.font = Font.mediumSystemFont(10);
  updated.textColor = THEME.textMuted;

  w.addSpacer(8);

  // KPI strip
  const kpi = w.addStack();
  kpi.bottomAlignContent();
  const total = kpi.addText(formatNumber(data.metrics.citations));
  total.font = Font.boldRoundedSystemFont(36);
  total.textColor = THEME.textPrimary;
  kpi.addSpacer(12);

  const deltaCol = kpi.addStack();
  deltaCol.layoutVertically();
  deltaCol.spacing = 4;
  addDeltaBadge(
    deltaCol,
    data.deltas && data.deltas.last_7d ? data.deltas.last_7d.citations : null,
    "7d",
    10
  );
  addDeltaBadge(
    deltaCol,
    data.deltas && data.deltas.last_30d ? data.deltas.last_30d.citations : null,
    "30d",
    10
  );

  kpi.addSpacer();

  const indices = kpi.addStack();
  indices.spacing = 14;
  addMetricCell(indices, "h-index", data.metrics.h_index, 16);
  addMetricCell(indices, "i10-index", data.metrics.i10_index, 16);
  if (typeof data.metrics.citations_5y === "number") {
    addMetricCell(indices, "5y", data.metrics.citations_5y, 16);
  }

  w.addSpacer(10);

  // Main chart
  const chart = chooseChart(data, chartMode, true, 300, 96, true);
  if (chart.image) {
    const label = w.addText(chart.title);
    label.font = Font.semiboldSystemFont(10.5);
    label.textColor = THEME.textSecondary;
    w.addSpacer(3);
    const img = w.addImage(chart.image);
    img.imageSize = new Size(300, 96);
    img.centerAlignImage();
  }

  w.addSpacer(10);

  // Divider
  const div = w.addStack();
  div.size = new Size(0, 1);
  div.backgroundColor = THEME.divider;

  w.addSpacer(8);

  // Top papers
  const pTitle = w.addText("TOP PAPERS");
  pTitle.font = Font.boldSystemFont(9.5);
  pTitle.textColor = THEME.textMuted;
  w.addSpacer(4);

  const papers = Array.isArray(data.top_papers) ? data.top_papers.slice(0, 4) : [];
  if (!papers.length) {
    const empty = w.addText("No paper breakdown available.");
    empty.font = Font.regularSystemFont(11);
    empty.textColor = THEME.textMuted;
  } else {
    papers.forEach((p, idx) => {
      const pRow = w.addStack();
      pRow.centerAlignContent();
      const t = pRow.addText(p.title || "Untitled");
      t.font = Font.mediumSystemFont(11);
      t.textColor = THEME.textPrimary;
      t.lineLimit = 1;
      pRow.addSpacer(8);
      const c = pRow.addText(formatNumber(p.citations));
      c.font = Font.boldSystemFont(11);
      c.textColor = THEME.accent;
      if (idx < papers.length - 1) w.addSpacer(5);
    });
  }

  w.addSpacer();
  return w;
}

async function main() {
  const { url, chartMode } = parseWidgetParameter(args.widgetParameter);
  const { data, isCached } = await loadData(url);

  if (!data) {
    const errWidget = buildErrorWidget(url);
    if (config.runsInWidget) {
      Script.setWidget(errWidget);
    } else {
      await errWidget.presentMedium();
    }
    Script.complete();
    return;
  }

  const family = config.widgetFamily || "medium";
  let widget;
  if (family === "small") {
    widget = buildSmallWidget(data, isCached, chartMode);
  } else if (family === "large") {
    widget = buildLargeWidget(data, isCached, chartMode);
  } else {
    widget = buildMediumWidget(data, isCached, chartMode);
  }

  if (config.runsInWidget) {
    Script.setWidget(widget);
  } else {
    await widget.presentMedium();
  }
  Script.complete();
}

await main();
