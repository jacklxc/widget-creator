// Stock & ETF Key-Level Alerts Widget for iPhone Scriptable
// Source repo: https://github.com/jacklxc/widget-creator
//
// Privacy-first default: reads `stocks.json` directly from iCloud Drive
// (`Scriptable/stocks.json`), generated locally by `stock-analysis --sync-icloud`.
//
// Widget Parameter (optional):
//   - Empty: reads `stocks.json` from iCloud Drive
//   - "filename.json": reads a different JSON file from Scriptable iCloud folder
//   - "https://...": fetches JSON from a remote URL instead

const DEFAULT_FILENAME = "stocks.json";
const LOCAL_CACHE_FILE = "stock-levels-widget-cache.json";

const THEME = {
  bgTop: Color.dynamic(new Color("#FFFFFF"), new Color("#0B1120")),
  bgBottom: Color.dynamic(new Color("#F1F5F9"), new Color("#111827")),
  textPrimary: Color.dynamic(new Color("#0F172A"), new Color("#F8FAFC")),
  textSecondary: Color.dynamic(new Color("#475569"), new Color("#94A3B8")),
  textMuted: Color.dynamic(new Color("#64748B"), new Color("#64748B")),
  accent: Color.dynamic(new Color("#2563EB"), new Color("#60A5FA")),
  green: Color.dynamic(new Color("#15803D"), new Color("#4ADE80")),
  greenBg: Color.dynamic(new Color("#16A34A", 0.12), new Color("#22C55E", 0.2)),
  amber: Color.dynamic(new Color("#B45309"), new Color("#FBBF24")),
  amberBg: Color.dynamic(new Color("#F59E0B", 0.14), new Color("#F59E0B", 0.22)),
  red: Color.dynamic(new Color("#B91C1C"), new Color("#F87171")),
  redBg: Color.dynamic(new Color("#EF4444", 0.12), new Color("#EF4444", 0.2)),
  neutralBg: Color.dynamic(new Color("#64748B", 0.1), new Color("#94A3B8", 0.16)),
  divider: Color.dynamic(new Color("#0F172A", 0.08), new Color("#FFFFFF", 0.09)),
};

function makeGradient() {
  const g = new LinearGradient();
  g.colors = [THEME.bgTop, THEME.bgBottom];
  g.locations = [0, 1];
  g.startPoint = new Point(0, 0);
  g.endPoint = new Point(0, 1);
  return g;
}

function writeCache(data) {
  try {
    const fm = FileManager.local();
    fm.writeString(fm.joinPath(fm.documentsDirectory(), LOCAL_CACHE_FILE), JSON.stringify(data));
  } catch (_) {}
}

function readCache() {
  try {
    const fm = FileManager.local();
    const p = fm.joinPath(fm.documentsDirectory(), LOCAL_CACHE_FILE);
    if (!fm.fileExists(p)) return null;
    return JSON.parse(fm.readString(p));
  } catch (_) {
    return null;
  }
}

async function loadStocksData(paramRaw) {
  const param = (paramRaw || "").trim();
  if (/^https?:\/\//i.test(param)) {
    try {
      const req = new Request(param);
      req.timeoutInterval = 10;
      const data = await req.loadJSON();
      if (data && Array.isArray(data.tickers)) {
        writeCache(data);
        return { data, sourceLabel: "url" };
      }
    } catch (err) {
      console.log(`Remote fetch failed: ${err}`);
    }
    const cached = readCache();
    return cached ? { data: cached, sourceLabel: "cached" } : { data: null, sourceLabel: "none" };
  }

  const filename = param || DEFAULT_FILENAME;
  try {
    const fm = FileManager.iCloud();
    const path = fm.joinPath(fm.documentsDirectory(), filename);
    if (fm.fileExists(path)) {
      if (!fm.isFileDownloaded(path)) {
        await fm.downloadFileFromiCloud(path);
      }
      const data = JSON.parse(fm.readString(path));
      if (data && Array.isArray(data.tickers)) {
        writeCache(data);
        return { data, sourceLabel: "iCloud" };
      }
    }
  } catch (err) {
    console.log(`iCloud read failed: ${err}`);
  }

  // Fallback to local Scriptable documents folder
  try {
    const fm = FileManager.local();
    const path = fm.joinPath(fm.documentsDirectory(), filename);
    if (fm.fileExists(path)) {
      const data = JSON.parse(fm.readString(path));
      if (data && Array.isArray(data.tickers)) {
        return { data, sourceLabel: "local" };
      }
    }
  } catch (_) {}

  const cached = readCache();
  return cached ? { data: cached, sourceLabel: "cached" } : { data: null, sourceLabel: "none" };
}

function fmtPrice(v) {
  if (typeof v !== "number" || !isFinite(v)) return "—";
  return `$${v.toFixed(v >= 100 ? 0 : 2)}`;
}

function fmtPriceFull(v) {
  if (typeof v !== "number" || !isFinite(v)) return "—";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v) {
  if (typeof v !== "number" || !isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function fmtTime(iso, sourceLabel) {
  if (!iso) return sourceLabel;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return sourceLabel;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}/${dd} · ${sourceLabel}`;
}

function statusMeta(row) {
  if (row.alert_status === "TRIGGERED") {
    return row.alert_side === "buy"
      ? { text: "BUY", color: THEME.green, bg: THEME.greenBg, dot: "●" }
      : { text: "SELL", color: THEME.red, bg: THEME.redBg, dot: "●" };
  }
  if (row.alert_status === "APPROACHING") {
    return { text: "NEAR", color: THEME.amber, bg: THEME.amberBg, dot: "●" };
  }
  return { text: "WATCH", color: THEME.textMuted, bg: THEME.neutralBg, dot: "○" };
}

function addPill(parent, text, textColor, bgColor, fontSize = 8.5) {
  const pill = parent.addStack();
  pill.cornerRadius = 5;
  pill.setPadding(2, 5, 2, 5);
  pill.backgroundColor = bgColor;
  const t = pill.addText(text);
  t.font = Font.boldSystemFont(fontSize);
  t.textColor = textColor;
  t.lineLimit = 1;
  return pill;
}

function buildEmptyWidget() {
  const w = new ListWidget();
  w.backgroundGradient = makeGradient();
  w.setPadding(14, 14, 14, 14);
  const title = w.addText("Stock Levels");
  title.font = Font.boldSystemFont(14);
  title.textColor = THEME.textPrimary;
  w.addSpacer(6);
  const msg = w.addText(
    "stocks.json not found in iCloud Scriptable folder.\nRun: python3 -m stock_analysis analyze --sync-icloud"
  );
  msg.font = Font.regularSystemFont(10.5);
  msg.textColor = THEME.textSecondary;
  return w;
}

function fgStyle(score) {
  if (typeof score !== "number") return { color: THEME.textMuted, bg: THEME.neutralBg };
  if (score <= 25) return { color: THEME.red, bg: THEME.redBg };
  if (score <= 45) return { color: THEME.amber, bg: THEME.amberBg };
  if (score <= 55) return { color: THEME.textSecondary, bg: THEME.neutralBg };
  return { color: THEME.green, bg: THEME.greenBg };
}

function buildSmall(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeGradient();
  w.setPadding(12, 12, 11, 12);

  const head = w.addStack();
  head.centerAlignContent();
  const title = head.addText("LEVELS");
  title.font = Font.boldSystemFont(10);
  title.textColor = THEME.accent;
  head.addSpacer();
  if (data.sentiment && typeof data.sentiment.score === "number") {
    const fg = fgStyle(data.sentiment.score);
    addPill(head, `F&G ${Math.round(data.sentiment.score)}`, fg.color, fg.bg, 8);
  } else {
    const tCount = data.triggered_count || 0;
    const aCount = data.approaching_count || 0;
    const badge = head.addText(`${tCount}T · ${aCount}N`);
    badge.font = Font.semiboldSystemFont(9);
    badge.textColor = tCount > 0 ? THEME.green : THEME.textMuted;
  }

  w.addSpacer(6);

  const rows = (data.tickers || []).slice(0, 3);
  rows.forEach((row, idx) => {
    const meta = statusMeta(row);
    const r = w.addStack();
    r.centerAlignContent();

    const dot = r.addText(meta.dot);
    dot.font = Font.systemFont(9);
    dot.textColor = meta.color;
    r.addSpacer(4);

    const sym = r.addText(row.symbol);
    sym.font = Font.boldSystemFont(12);
    sym.textColor = THEME.textPrimary;
    r.addSpacer();

    const rightCol = r.addStack();
    rightCol.layoutVertically();
    const p = rightCol.addText(fmtPrice(row.price));
    p.font = Font.semiboldSystemFont(11);
    p.textColor = THEME.textPrimary;
    p.rightAlignText();

    const targetDist =
      typeof row.alert_dist_pct === "number" ? row.alert_dist_pct : row.s1_dist_pct;
    const sub = rightCol.addText(
      row.s1 != null ? `S1 ${fmtPct(targetDist)}` : "—"
    );
    sub.font = Font.mediumSystemFont(8.5);
    sub.textColor = meta.color;
    sub.rightAlignText();

    if (idx < rows.length - 1) w.addSpacer(5);
  });

  w.addSpacer();

  const foot = w.addText(fmtTime(data.updated_at, sourceLabel));
  foot.font = Font.mediumSystemFont(8);
  foot.textColor = THEME.textMuted;
  return w;
}

function buildMedium(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeGradient();
  w.setPadding(12, 14, 11, 14);

  const head = w.addStack();
  head.centerAlignContent();
  const title = head.addText("STOCK LEVELS");
  title.font = Font.boldSystemFont(10);
  title.textColor = THEME.accent;
  head.addSpacer(6);
  if (data.sentiment && typeof data.sentiment.score === "number") {
    const fg = fgStyle(data.sentiment.score);
    addPill(head, `F&G ${Math.round(data.sentiment.score)} ${data.sentiment.rating || ""}`.trim(), fg.color, fg.bg, 8.2);
    head.addSpacer(4);
  }
  addPill(head, `${data.approaching_count || 0} Near`, THEME.amber, THEME.amberBg, 8.2);
  head.addSpacer();
  const updated = head.addText(fmtTime(data.updated_at, sourceLabel));
  updated.font = Font.mediumSystemFont(8.5);
  updated.textColor = THEME.textMuted;

  w.addSpacer(8);

  const rows = (data.tickers || []).slice(0, 4);
  rows.forEach((row, idx) => {
    const meta = statusMeta(row);
    const r = w.addStack();
    r.centerAlignContent();

    const symBox = r.addStack();
    symBox.size = new Size(52, 0);
    const sym = symBox.addText(row.symbol);
    sym.font = Font.boldSystemFont(12);
    sym.textColor = THEME.textPrimary;

    const priceBox = r.addStack();
    priceBox.size = new Size(64, 0);
    const price = priceBox.addText(fmtPriceFull(row.price));
    price.font = Font.semiboldSystemFont(11);
    price.textColor = THEME.textPrimary;
    price.lineLimit = 1;

    const lvlLabel = row.alert_target != null ? `${row.alert_label || "Lvl"} ${fmtPrice(row.alert_target)}` : `S1 ${fmtPrice(row.s1)}`;
    const lvlBox = r.addStack();
    lvlBox.size = new Size(88, 0);
    const lvl = lvlBox.addText(lvlLabel);
    lvl.font = Font.mediumSystemFont(10);
    lvl.textColor = THEME.textSecondary;
    lvl.lineLimit = 1;

    const distVal = typeof row.alert_dist_pct === "number" ? row.alert_dist_pct : row.s1_dist_pct;
    const dist = r.addText(fmtPct(distVal));
    dist.font = Font.semiboldSystemFont(10);
    dist.textColor = meta.color;

    r.addSpacer();

    addPill(r, meta.text, meta.color, meta.bg, 8);

    if (idx < rows.length - 1) {
      w.addSpacer(4);
      const div = w.addStack();
      div.size = new Size(0, 0.7);
      div.backgroundColor = THEME.divider;
      w.addSpacer(4);
    }
  });

  w.addSpacer();
  return w;
}

function buildLarge(data, sourceLabel) {
  const w = new ListWidget();
  w.backgroundGradient = makeGradient();
  w.setPadding(15, 16, 13, 16);

  const head = w.addStack();
  head.centerAlignContent();
  const tBlock = head.addStack();
  tBlock.layoutVertically();
  const tag = tBlock.addText("STOCK & ETF LEVELS");
  tag.font = Font.boldSystemFont(10);
  tag.textColor = THEME.accent;
  const sub = tBlock.addText(
    `${data.count || 0} tracked · ${data.triggered_count || 0} triggered · ${data.approaching_count || 0} near` +
      (data.sentiment && typeof data.sentiment.score === "number"
        ? ` · F&G ${Math.round(data.sentiment.score)} (${data.sentiment.rating})`
        : "")
  );
  sub.font = Font.mediumSystemFont(10.5);
  sub.textColor = THEME.textSecondary;
  head.addSpacer();
  const updated = head.addText(fmtTime(data.updated_at, sourceLabel));
  updated.font = Font.mediumSystemFont(9.5);
  updated.textColor = THEME.textMuted;

  w.addSpacer(10);

  // Column header
  const col = w.addStack();
  col.centerAlignContent();
  const hLabels = [
    ["TICKER", 58],
    ["PRICE", 68],
    ["S1 SUPP", 62],
    ["R1 RES", 62],
    ["RSI", 36],
  ];
  for (const [text, width] of hLabels) {
    const b = col.addStack();
    b.size = new Size(width, 0);
    const t = b.addText(text);
    t.font = Font.boldSystemFont(8.5);
    t.textColor = THEME.textMuted;
  }
  col.addSpacer();
  w.addSpacer(6);

  const rows = (data.tickers || []).slice(0, 8);
  rows.forEach((row, idx) => {
    const meta = statusMeta(row);
    const r = w.addStack();
    r.centerAlignContent();

    const sBox = r.addStack();
    sBox.size = new Size(58, 0);
    const sym = sBox.addText(row.symbol);
    sym.font = Font.boldSystemFont(12);
    sym.textColor = THEME.textPrimary;

    const pBox = r.addStack();
    pBox.size = new Size(68, 0);
    const p = pBox.addText(fmtPriceFull(row.price));
    p.font = Font.semiboldSystemFont(11);
    p.textColor = THEME.textPrimary;
    p.lineLimit = 1;

    const s1Box = r.addStack();
    s1Box.size = new Size(62, 0);
    const s1 = s1Box.addText(fmtPrice(row.s1));
    s1.font = Font.mediumSystemFont(10.5);
    s1.textColor = THEME.green;

    const r1Box = r.addStack();
    r1Box.size = new Size(62, 0);
    const r1 = r1Box.addText(fmtPrice(row.r1));
    r1.font = Font.mediumSystemFont(10.5);
    r1.textColor = THEME.textSecondary;

    const rsiBox = r.addStack();
    rsiBox.size = new Size(36, 0);
    const rsi = rsiBox.addText(typeof row.rsi14 === "number" ? row.rsi14.toFixed(0) : "—");
    rsi.font = Font.mediumSystemFont(10.5);
    rsi.textColor =
      typeof row.rsi14 === "number" && row.rsi14 <= 35
        ? THEME.green
        : typeof row.rsi14 === "number" && row.rsi14 >= 70
        ? THEME.red
        : THEME.textSecondary;

    r.addSpacer();
    addPill(r, meta.text, meta.color, meta.bg, 8);

    if (idx < rows.length - 1) {
      w.addSpacer(6);
      const div = w.addStack();
      div.size = new Size(0, 0.7);
      div.backgroundColor = THEME.divider;
      w.addSpacer(6);
    }
  });

  w.addSpacer();
  return w;
}

async function main() {
  const { data, sourceLabel } = await loadStocksData(args.widgetParameter);
  if (!data) {
    const empty = buildEmptyWidget();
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
