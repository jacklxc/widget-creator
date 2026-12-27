# widget-creator

为 iPhone **Scriptable** 自定义桌面小组件提供数据 JSON 与渲染脚本。当前内置 **Google Scholar 引用量追踪组件**，方便每天自动记录引用变化并在 iOS 桌面查看趋势。

## 目录结构

```text
widget-creator/
├── data/
│   └── scholar.json                     # Scriptable 直接读取的 JSON（含历史快照与增量）
├── scripts/
│   ├── fetch_scholar.py                 # 抓取 Google Scholar 并更新历史与 delta（纯标准库）
│   └── validate_json.py                 # 校验 data/scholar.json 结构
├── widgets/
│   └── google-scholar/
│       └── scriptable.js                # 复制粘贴进 iPhone Scriptable 的小组件脚本
├── tests/
│   └── test_fetch_scholar.py            # 单元测试
└── .github/workflows/
    └── update-scholar.yml               # 每日定时自动更新 GitHub Actions
```

## 快速开始

### 1. 推送到 GitHub

在 GitHub 上新建仓库 `jacklxc/widget-creator`（建议设为 Public，这样 Scriptable 可以免鉴权直接读取 Raw URL），然后推送：

```bash
cd /Users/lixiangci/repos/widget-creator
git remote add origin git@github.com:jacklxc/widget-creator.git
git push -u origin main
```

推送后你的 JSON 地址是：

```text
https://raw.githubusercontent.com/jacklxc/widget-creator/main/data/scholar.json
```

### 2. 自动更新（推荐配置 `SERPAPI_KEY`）

GitHub Actions 会每天 UTC 09:17 运行 [update-scholar.yml](.github/workflows/update-scholar.yml)（也可以在 Actions 页面手动触发）。

- 默认 Scholar ID：`DfYeDPwAAAAJ`（可在 Repo Settings → Secrets and variables → Actions → Variables 中设置 `SCHOLAR_ID` 覆盖）。
- 由于 Google Scholar 经常对云端 IP 触发人机验证，**强烈建议**在 Repo Secrets 中配置免费的 `SERPAPI_KEY`（[SerpAPI](https://serpapi.com/) 免费额度足够每天抓取 1 次）。
- 脚本在遇到验证码/限流时会直接失败退出，不会尝试绕过验证。也可以在本地手动记录一次快照：

```bash
python3 scripts/fetch_scholar.py \
  --source manual \
  --citations 1250 --h-index 18 --i10-index 25 \
  --data-path data/scholar.json
```

### 3. 在 iPhone Scriptable 上添加小组件

1. 在 App Store 安装 **Scriptable**。
2. 新建脚本，将 [`widgets/google-scholar/scriptable.js`](widgets/google-scholar/scriptable.js) 的完整内容复制进去，命名为 `Google Scholar`。
3. 回到 iPhone 主屏幕，长按空白处 → `+` → 搜索 **Scriptable**，选择 **Small / Medium / Large** 任意尺寸添加。
4. 长按新添加的小组件 → **编辑小组件**：
   - **Script**：选择 `Google Scholar`
   - **When Interacting**：`Run Script`（点击小组件会直接打开你的 Google Scholar 主页）
   - **Parameter**（可选）：
     - 留空：使用默认 JSON URL 与智能图表模式
     - `history`：显示历史引用量折线趋势
     - `yearly`：显示按年引用量柱状图
     - `https://你的其他地址/scholar.json|yearly`：自定义 URL 与图表模式

## 小组件功能

- **三种尺寸自适应**：
  - **Small**：总引用量 + 增量徽章（7d / prev / 30d）+ 迷你趋势图 + `h-index` / `i10-index`
  - **Medium**：左侧核心指标与 7d/30d 增量，右侧年度柱状图（或历史折线）+ 最高引论文
  - **Large**：完整 KPI 栏 + 大尺寸趋势图/柱状图 + Top 4 论文引用数
- **深色/浅色模式自动适配**（iOS 动态色）
- **本地缓存兜底**：断网或请求超时时自动展示上次缓存的数据并标注 `cached`

## JSON 数据契约 (`schema_version: 1`)

```json
{
  "schema_version": 1,
  "source": "serpapi",
  "author": {
    "name": "Xiangci Li",
    "affiliation": "...",
    "scholar_id": "DfYeDPwAAAAJ",
    "profile_url": "https://scholar.google.com/citations?user=DfYeDPwAAAAJ&hl=en"
  },
  "updated_at": "2026-12-26T09:17:00Z",
  "metrics": {
    "citations": 1234,
    "citations_5y": 987,
    "h_index": 18,
    "h_index_5y": 16,
    "i10_index": 25,
    "i10_index_5y": 22
  },
  "deltas": {
    "vs_previous": { "citations": 4, "h_index": 0, "i10_index": 0, "baseline_date": "2026-12-25" },
    "last_7d": { "citations": 14, "baseline_date": "2026-12-19" },
    "last_30d": { "citations": 54, "baseline_date": "2026-11-26" },
    "ytd": { "citations": 234, "baseline_date": "2025-12-31" }
  },
  "history": [
    { "date": "2026-12-25", "citations": 1230, "h_index": 18, "i10_index": 25 }
  ],
  "citations_by_year": [
    { "year": 2025, "count": 390 }
  ],
  "top_papers": [
    { "title": "Paper Title", "year": 2024, "citations": 320, "venue": "EMNLP 2024", "url": "https://..." }
  ]
}
```

## 本地验证

```bash
python3 -m unittest discover -s tests -v
python3 scripts/validate_json.py data/scholar.json
```
