# 首页、搜索与食谱详情交接

这版把正在编辑的筛选条件与列表实际使用的条件分开，统一了首页、搜索卡片和详情弹窗的样式，并在全量库记录了搜索与详情接口的耗时。开发分支为 `feat/b-search-ui`，性能基线取自 A 的提交 `564884f7bbc31b1dc5c779f7d01d091b2f66e20d`。

## 页面与验收

| 功能 | 可复现的结果 | 源码与记录 |
| --- | --- | --- |
| 首页与搜索结果 | 支持英文菜名、分类、总时长、来源评分筛选，可按 ID、评分或时长排序。查 `chicken` 后把输入改为 `pasta`，直接翻页仍显示 `chicken` 第 2 页。按回车后显示 `pasta` 第 1 页。 | [页面](../../frontend/index.html) · [搜索与详情交互](../../frontend/app.js) · [筛选与分页核对](b3_filters.json) |
| 请求失败与零结果 | 连续提交时，最后一次搜索决定列表。查询无结果时显示提示。新搜索失败可重试。翻页失败时保留当前列表，重试沿用目标页和上次提交的条件。 | [搜索验收](b3_browser.json) · [改版后回归](b4_b3_regression.json) |
| 食谱详情 | 搜索结果和 A 的食材找菜页均可打开 ID 38，显示 4 项食材、9 个步骤。ID 39 的 25 项空用量均显示“用量未知”。缺图和坏图显示“暂无图片”，详情请求失败可重试。 | [搜索与详情接口](../../backend/app/main.py) · [全量库页面核对](browser_check.json) · [弹窗验收](b4_browser.json) |
| 窄屏与样式 | 已检查 1440、390、320 像素宽的筛选、分页和详情。手机可折叠筛选，详情正文可独立滚动，关闭后焦点回到原卡片。A 可复用按钮、颜色及焦点样式，通过 `openRecipe(id, button)` 打开详情。 | [共用样式](../../frontend/styles.css) · [详情样式](../../frontend/recipe-detail.css) · [六张截图及 A 的接入说明](b4.md) |

## 全量库与性能基线

原始数据来自项目组的 `recipes.csv` 和 `reviews.csv`。导入 522,517 道食谱、7,309 种食材、4,131,652 条食谱与食材关系及 3,468,449 个步骤。1,401,982 条原始评论中，1,401,963 条关联成功，19 条进入隔离表。完整性检查为 `ok`，外键违规为 0。[导入记录](import_report.json)

2026-11-27 在 Windows 11、i5-13500HX、Python 3.12.14、SQLite 3.53.1、FastAPI 0.162.0 和 Uvicorn 0.54.0 下串行测量。每组预热 1 次，正式测 5 次，表中为中位数。HTTP 计时从本机发送 GET 到读完响应体。SQL 单独计时，从执行到取完结果。测量使用系统缓存，每页 24 条，按食谱 ID 升序。

| 查询条件 | 命中数或对象 | HTTP（ms） | 计数 SQL（ms） | 取当页 SQL（ms） |
| --- | ---: | ---: | ---: | ---: |
| 菜名 `chicken` | 49,458 | 113.67 | 89.08 | 5.66 |
| 菜名 `zzzbnomatchfoodqueryzz` | 0 | 15.64 | 0.41 | 0.06 |
| `chicken`，≤ 30 分钟 | 13,965 | 111.69 | 90.49 | 5.44 |
| Chicken 分类（ID 7），≤ 30 分钟 | 3,248 | 38.61 | 29.24 | 0.23 |
| `chicken`，分类 7，≤ 30 分钟，第 1 页 | 2,827 | 115.36 | 89.09 | 5.71 |
| 同条件，第 2 页 | 2,827 | 103.78 | 89.43 | 6.12 |
| 蓝莓甜品详情 | ID 38 | 15.07 | — | — |
| Biryani 详情 | ID 39 | 15.28 | — | — |

本版沿用现有 SQL 和索引。菜名搜索通过 SQLite 全文索引 FTS5 找到候选食谱，再按主键取数。`chicken` 的计数耗时为 89.08 ms，取 24 道食谱耗时为 5.66 ms。下一轮先比较计数查询。8 个用例各自连续 6 次返回相同内容，原始记录保留了 SQL、参数、查询计划和每次耗时。[原始测量](baseline.json) · [测量脚本](../../scripts/benchmark_b.py)

## 在另一台电脑复跑

从仓库根目录执行。按项目 README 安装 Python 依赖，准备支持 FTS5 的 SQLite CLI，将两份完整 CSV 放入 `data/raw/`。已有同版 `data/b_full.db` 可直接启动服务。[项目环境与数据准备](../../README.md)

**首次建库**（Windows PowerShell，假设 SQLite CLI 位于 `tools/`）

```powershell
.\.venv\Scripts\python.exe scripts/import_data.py --sqlite tools/sqlite3.exe --db data/b_full.db --limit 0
```

核对原始文件时可使用以下 SHA-256 指纹。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| recipes.csv | 704,213,964 | `7d564e2fabb9d50d101c4605bddec2612b5e10225778ab015ab68490452788c2` |
| reviews.csv | 496,098,450 | `3c0023cb8c01d626b6790f5203c74e95a755a6a47f5e2e20fbf8175d3334fd4b` |

**启动全量服务**。保留此终端，在浏览器打开 `http://127.0.0.1:8766/`。

```powershell
$env:APP_DB_PATH = 'data/b_full.db'
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766
```

**在第二个终端复测**。先单独完成性能测量，再依次执行接口核对和浏览器验收。浏览器检查使用 Node.js 22+ 和 Chrome 或 Chromium，可用 `CHROME_BIN` 指定浏览器。结果与新截图写入本地 `data/`。

```powershell
.\.venv\Scripts\python.exe scripts/benchmark_b.py --db data/b_full.db --base http://127.0.0.1:8766 --category-id 7 --output data/baseline-rerun.json
.\.venv\Scripts\python.exe scripts/check_b3_filters.py --db data/b_full.db --base http://127.0.0.1:8766 --output data/b3-filters-rerun.json
node scripts/test_b_search_ui.mjs --base http://127.0.0.1:8766 --output data/b3-browser-rerun.json
node scripts/test_b_layout.mjs --base http://127.0.0.1:8766 --output-dir data/b4-rerun
```
