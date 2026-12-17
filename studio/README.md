# 手写报告工作台

一个本地网页，把「学习通下载课件 → 选择手写字迹 → DeepSeek 生成报告正文 → Inko 手写 → 合成 PDF」串起来。页面只监听 `127.0.0.1`，数据留在本机；运行中会调用学习通、DeepSeek 和 Inko 的接口。

## 启动

在工作区根目录双击 `start-studio.cmd`，或在终端执行：

```powershell
node studio/server.js
```

默认地址：<http://127.0.0.1:8787>。需要换端口时设置环境变量 `STUDIO_PORT`。`start-studio.cmd` 会自动打开浏览器；后台运行时也可以直接访问这个地址。

如果服务已经在运行，再双击 `start-studio.cmd` 会直接打开现有页面；未运行时才会启动服务后再打开浏览器。也可以右键该文件选择「发送到 → 桌面快捷方式」。

要求：

- Node.js 22+
- Python 3（需要安装 `fitz` / PyMuPDF、`Pillow`、`python-pptx`）
- 已安装的 Inko CLI：`.tools/inko-skill/`
- 已有的学习通 Cookie：`.chaoxing/cookie.txt` 或 `.chaoxing/cookies.json`
- 已有的 Inko API key：`.inko/key`
- DeepSeek API key：默认自动读取当前 DSH 配置里的 `DEEPSEEK_API_KEY`；也可以在工作台的「首次设置」中换成本地 key

## 首次设置页会引导什么

1. **学习通 Cookie**：页面会给出 F12/Network 的步骤，也支持直接粘贴 `Copy as cURL` 的内容。保存前会调用学习通校验账号。
2. **Inko API key**：在 <https://inkotype.com> 的账户里创建，粘贴后验证并保存。
3. **DeepSeek 视觉凭证**：页面会自动检测当前 DSH 的 DeepSeek key，并选择支持图片输入的 `deepseek-flash`。如果检测不到，可以在设置里手动填写。

这些设置只需要做一次。Cookie 过期后回来重新粘贴即可。

## 各步骤

### 手写字迹

- 字迹来自 Inko 字迹库，含公式报告使用 `Logic 1`，纯文字报告使用 `Lyric 1`。
- 字迹卡片会显示预览；也可以按「No.374」这样的编号搜索。
- 自己的字迹是在 Inko 网站的专属字迹入口录入字样并训练后得到的；每个账号 1 个免费席位、2 次训练机会。训练完成后点「刷新字迹库」。
- 专属字迹当前只支持 `Lyric 1`；如果选择专属字迹，报告会用纯文字表达公式，不使用 LaTeX。

### 下载课件

- 粘贴一个或多个学习通章节链接后读取附件列表。
- 默认勾选 PPT/PPTX/PDF；也可以用「只选 PPT/PPTX」或「只选 PDF」。
- 文件保存到 `example/`。PPTX 可以继续用于报告生成；旧版 `.ppt` 不能自动读取。

### 生成报告

- 选择课件 PDF/PPTX，上传一张或多张手写实验数据图。
- 点击「生成手写报告」后，会自动：
  1. 渲染/提取课件页面和手写数据图；
  2. 调用 DeepSeek 视觉模型生成报告正文；
  3. 自动修正 Inko 不支持的数学符号、百分号和希腊单位；
  4. 用所选字迹交给 Inko 生成手写页；
  5. 第 1 页叠到已校准的空白记录纸上，后续白纸，最后合成 PDF。
- 没有额外的“是否把资料交给 AI”确认步骤，点击开始后直接执行。
- 第 1 页使用 `report/inputs/blank_record_sheet.jpg` 校准过的海南大学记录纸版式，题头保持空白；接续页是白纸。换记录纸模板需要重新量测 `report/safe_area.json` 并重做 `report/work/page1_background.png`。
- 手写页会保留 Inko 的「AI生成·Inko」标识和 PDF/AIGC 元数据，这是 Inko 的标识要求。

## 注意

- AI 正文和手写结果会读图识别，存在读错小数、正负号或字迹不清的可能。页面会展示 AI 正文，提交前请核对数据，尤其是原始记录里的测量值。
- 生成的报告页数随内容自动调整，最后可能有一页内容较少；这是分页结果，不是丢内容。
- 服务是本地进程，没有账号系统；不要绑定到公网，也不要把 `.chaoxing/`、`.inko/`、`.studio/` 下的文件发给别人。这些目录已在 `.gitignore` 中忽略。
- 报告任务队列保存在内存里；重启服务会丢失正在运行的任务状态，但已生成文件仍留在 `.studio/jobs/`。
- 默认 PDF/PPTX 读取；PPTX 通过 `python-pptx` 提取逐页文字和内嵌图片，不会把它转成幻灯片截图。遇到只有一个 `.ppt` 的旧文件时，请先另存为 PDF/PPTX。
- 如果 DSH 的 DeepSeek 凭证不可用，工作台会在设置页提示；此时填写一个支持图片输入的 DeepSeek API key 即可。
