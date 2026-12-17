# 实验05 集成运算电路：手写实验报告

本目录把第一张手写数据图、第二张空白记录纸和 12 页课程 PDF 合成为一份
3 页的手写风格实验报告。第 1 页套用空白记录纸，第 2、3 页为白纸续页；
记录纸的题头填写栏全部留空。

## 结果文件

- `out/实验05_集成运算电路_实验报告_手写版.pdf`（3 页）
- `out/pages/page-1.png`、`page-2.png`、`page-3.png`
- `report_text.md`：打字版正文（用于校对）
- `data.json`：手写数据的逐项转录
- `data_check.md`：理论值、实测值和误差核对表
- `safe_area.json`：图2的排版安全区量测结果
- `work/`：中间排版的预览、Inko 原始输出与合成检查文件

每页都保留 Inko 的可见标识「AI生成 · Inko」，最终 PDF 内也写入了 AIGC
元数据。生成页面是二维平面页，没有照片效果、透视或纸张卷曲。

## 图 2 的版式量测

原图尺寸 `1780×2353`。等比例适配 A4 宽度（210 mm）后，图像高约 277.6 mm，
垂直居中放置。正文大框的原图像素边界约为 `(160, 556)` 到 `(1646, 2241)`；
换算到 A4 并四周内缩后，写字安全区为：

- x：28.88–184.19 mm
- y：83.29–266.09 mm

题头填写栏全部不写。Inko 标识保留在页面底部右侧；实测标识比技能文档中的
60×18 mm 更大，因此下边距预留了更大的 120–210 mm × 270–297 mm 区域。
这些数值记录在 `safe_area.json`，由 `scripts/prepare_background.py` 生成
`work/page1_background.png` 和 `work/page1_safe_preview.png`。

## 最终页面来源

- 第 1 页：`work/inko/page1_3_rewrite/page-1.png`，由 1+3 合并任务
  `1be99b4b-1d27-4382-b260-eff164654f66` 生成（它是任务
  `770b4643-76d7-4eaa-bd98-d2c189afd5eb` 的免费 rewrite，选用其第 1 页）。
  先提取透明笔迹层，再叠到 `work/page1_background.png` 上。
- 第 2、3 页：`work/inko/page2_3/page-1.png` 和 `page-2.png`，
  来自任务 `93dc7b83-85b6-4f00-981f-49fc9e0ff3b5`。
- 第 2、3 页原文为让手写更清楚，器材与计算部分改用纯文本写法（例如
  `Ui`、`Uo`、`uA741`、`10千欧`、`Av`），数据没有改动。

## Inko 设置

- 模型：`logic-1`；第 1 页含公式，第 2、3 页以纯文本为主
- 字迹：预设 `No.374`（在候选字迹预览中选择的工整款）
- 字号：4.8 mm；行距：1.5 倍；黑色笔
- 第 1 页版心：A4 安全区；第 2/3 页版心：白纸 A4

## 复现

依赖本地 `.tools/inko-skill` 中的 Inko CLI 和 Pillow/numpy。

```powershell
# 生成“第1页 + 第3页”的两页任务（最终只取第1页）
python report/scripts/build_combined_layout.py 1 3
python report/scripts/build_expanded_body.py report/layout_page1_3_combined.json report/work/body_page1_3.json
node report/scripts/inko_api.js layout report/work/body_page1_3.json report/work/plan_page1_3_combined.json
node report/scripts/inko_api.js submit report/work/body_page1_3.json <idempotency-key> report/work/job_page1_3.json
node report/scripts/inko_wait_download.js <job-id> report/work/inko/page1_3

# 生成简化后的“第2页 + 第3页”任务
python report/scripts/build_combined_layout.py 2 3
python report/scripts/build_expanded_body.py report/layout_page2_3_combined.json report/work/body_page2_3.json
node report/scripts/inko_api.js layout report/work/body_page2_3.json report/work/plan_page2_3_combined.json
node report/scripts/inko_api.js submit report/work/body_page2_3.json <idempotency-key> report/work/job_page2_3.json
node report/scripts/inko_wait_download.js <job-id> report/work/inko/page2_3

# 合成第1页底图，并用 Inko 的 PDF 工具生成最终 PDF
python report/scripts/compose_report.py
```

本机 Python 的 urllib 偶尔会对 Inko API 报 TLS EOF，所以实际提交和下载用了
`scripts/inko_api.js` 与 `scripts/inko_wait_download.js` 的 Node 实现；Inko CLI
负责本地 layout 展开和最终合成脚本。重新生成会得到不同的手写随机种子，
最终文件是否逐像素一致不能保证。

Inko API key 通过 `inko.py auth --project` 保存在 `.inko/key`（项目级，
`.inko/` 已加入 `.gitignore`）；也可以使用环境变量 `INKO_API_KEY`。
不要把 key 写进报告或提交记录。手写推理按 Inko 当前说明为免费，非零报价会被
`--max-cents 0` 拦截。

## 数据说明

第一张手写图的“反相加法第 4 组”原有记录为 `Ui1=0.10V`、`Ui2=0.05V`、
`Uo=0.664V`；按公式理论幅值约 `1.50V`，相对误差约 55.7%，大于其余组。
用户要求“一切以手写笔记数据为准、直接录入”，因此报告按记录原值写入，
没有改动数据；误差分析中说明了该组偏差较大及可能原因。
