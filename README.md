# 学习通（超星）章节 PPT 下载器

把学习通章节页里的 **PPT / PPTX / PDF 附件**下载到本地 `example/` 目录。  
脚本只使用 Node.js 内置模块，不需要 `npm install`；换一个学习通章节链接也可以直接用。

## 文件说明

| 文件 | 用途 |
| --- | --- |
| `chaoxing-download.js` | 主程序：解析章节链接、读取附件列表、下载文件 |
| `chaoxing-login.js` | 可选的扫码登录助手，用来生成可复用的 Cookie 文件 |
| `lib.js` | 共用工具（Cookie、HTTP、Chrome 开发者工具连接） |
| `test/parse.test.js` | 解析逻辑的单元测试 |
| `example/` | 默认下载目录 |
| `.chaoxing/` | 保存登录 Cookie、二维码和独立 Chrome 配置（已在 `.gitignore` 中忽略） |

环境要求：**Node.js 22 或更新版本**（使用内置 `fetch` 和 `WebSocket`）。

## 推荐用法：复用 Chrome 里已有的学习通登录态

学习通接口需要登录 Cookie。最省事的做法是从已经登录的 Chrome 里导出一次 Cookie：

1. 在 Chrome 里打开一个学习通章节页，确认已登录。
2. 按 `F12` 打开开发者工具，切到 **Network（网络）** 面板。
3. 按 `F5` 刷新页面（如果列表为空，先刷新再找）。
4. 点击任意一个域名是 `*.chaoxing.com` 的请求，例如 `mooc1.chaoxing.com` 的 `studentstudy?...` /
   `knowledge/cards?...`，或 `kb.chaoxing.com` 等其他学习通请求。
   只要请求头 Cookie 里包含 `_uid`、`_d`、`vc3` 等登录字段即可；不要求一定是 `mooc1` 的请求。
5. 在右侧 **Headers（标头）** → **Request Headers（请求标头）** 中找到 `cookie:`，复制整行的值。
   - 也可以右键该请求 → **Copy** → **Copy as cURL (bash)**，复制整段文本。
6. 把复制的内容保存为 `D:\AutoPass\.chaoxing\cookie.txt`：
   - 既可以是原始 Cookie 行（`_uid=...; _d=...; ...`）；
   - 也可以直接粘贴整段 cURL 文本，程序会自动提取里面的 Cookie。
7. 运行下载命令：

```powershell
node chaoxing-download.js "https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=...&courseId=...&clazzid=...&cpi=...&enc=...&mooc2=1&hidetype=0&fanyaVersion=0&openc=..."
```

程序默认读取 `.chaoxing/cookies.json` 或 `.chaoxing/cookie.txt`，保存到 `./example`。
如果要限制只下载 PPT/PPTX：

```powershell
node chaoxing-download.js --types ppt,pptx "章节链接1" "章节链接2"
```

> 也可以把 Cookie 粘贴到聊天里让我帮你保存；但它是账号登录凭据，不要发给不信任的人。
> Cookie 失效后重新导出一次即可。`.chaoxing/` 里的文件等同于登录态，不用时可直接删除。

### 换别的学习通链接

只要链接是形如以下地址的章节页，直接替换命令行里的链接即可：

```
https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=...&courseId=...&clazzid=...&cpi=...&enc=...&mooc2=1&...
```

支持一次传多个链接；`chapterId` 也兼容 `knowledgeid` / `knowledgeId`。
程序会从链接参数里提取 `chapterId`、`courseId`、`clazzid`、`cpi` 等信息，
再请求该章节的卡片接口，找到 PPT/PDF 附件后通过平台的状态接口取得原始下载地址。

### 常用选项

| 选项 | 说明 |
| --- | --- |
| `--out <目录>` | 保存目录，默认 `./example` |
| `--types <列表>` | 下载类型，默认 `ppt,pptx,pdf`；`--types all` 表示常见文档类型 |
| `--cookie <字符串>` | 直接传入 Cookie 请求头 |
| `--cookie-file <文件>` | 指定 Cookie 文件（原始 Cookie 头、cURL 文本或 JSON） |
| `--cdp <端口\|地址>` | 从已开启远程调试端口的 Chrome 读取 Cookie |
| `--overwrite` | 覆盖已有同名文件 |
| `--dry-run` | 只列出发现的附件，不下载 |
| `--verbose` | 打印卡片页扫描过程，便于排查 |
| `--json` | 输出机器可读的汇总 JSON |

退出码：`0` 成功；`1` 部分或全部失败；`2` 未登录或登录已过期。

## 可选：用扫码方式生成 Cookie

如果不想手动导出 Cookie，可以运行：

```powershell
node chaoxing-login.js
```

它会启动一个**独立的无界面 Chrome**（不会影响你日常浏览器的标签页），打开学习通登录页，
把二维码保存到 `.chaoxing/login-qr.png`。用手机「学习通」App 扫码并确认后，
Cookie 会保存到 `.chaoxing/cookies.json`，之后就可以直接运行 `chaoxing-download.js`。
二维码过期时程序会自动刷新页面并更新图片。

常用参数：

- `--headful`：显示浏览器窗口。
- `--timeout 300`：等待扫码的秒数。
- `--attach 9222`：连接到已经用 `--remote-debugging-port=9222` 启动的 Chrome，而不是新开浏览器。
- `--qr <文件>`、`--out <文件>`、`--profile <目录>`：自定义保存位置。

> 在受限沙箱里运行扫码助手时，需要允许它启动 Chrome；普通终端里没有这个限制。

## 工作方式

1. 用登录 Cookie 请求 `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards`
   获取章节卡片页，解析 iframe 的 `data` JSON 和脚本里的 `mArg`，提取附件 `objectid`、文件名和类型。
2. 对每个 PPT/PDF 附件请求
   `https://mooc1.chaoxing.com/ananas/status/{objectid}?flag=normal`，
   取得平台生成的 `download` 地址（没有时退回 `pdf` 地址）。
3. 流式下载文件到 `example/`。Cookie 只会发送到 `*.chaoxing.com`，
   重定向到其他域名时会自动去掉 Cookie。
4. 文件名沿用课程附件名并清理 Windows 不允许的字符；同名文件自动加 ` (2)` 序号，
   已存在的文件默认跳过，`--overwrite` 可覆盖。

## 常见问题

- **提示登录已过期**：重新导出 Cookie，或重新运行 `chaoxing-login.js`。
- **没有符合类型的文档**：可能章节里只有视频/作业；加 `--verbose` 看扫描结果，
  或用 `--types all` 放宽类型。
- **平台尚未生成下载地址**：先用浏览器正常打开该附件一次，或稍后重试。
- **下载到的扩展名和内容不一致**：脚本会检查文件头并给出提示；部分扫描版 PPT
  在平台侧可能只有 PDF 预览文件，脚本会保留平台提供的文件。
- **Node 版本报错**：需要 Node.js 22+；运行 `node --version` 检查。
- **保存时报 EPERM / 访问被拒绝**：当前终端可能运行在只读或受限沙箱中。
  请让 Node 进程对目标目录（默认 `example/`）有写权限，或在允许写入的终端里运行；
  Cookie 读取和网络请求不受这个限制。

## 测试

```powershell
node test/parse.test.js
```


## 手写实验报告

本目录的 `report/` 包含根据课程 PDF、手写数据和空白记录纸生成的
「实验05 集成运算电路」手写实验报告及复现步骤，详见
[report/README.md](</D:/AutoPass/report/README.md>)。

## 网页工作台

如果不想每次手动输入命令，可以启动本地网页工作台：

```powershell
node studio/server.js
# 或双击工作区根目录的 start-studio.cmd（会自动打开浏览器）
```

默认地址为 <http://127.0.0.1:8787>。首次进入会引导配置学习通 Cookie、Inko key 和 DeepSeek 视觉凭证；之后可以选择手写字迹、粘贴章节链接下载 PPT，并一键生成手写报告。完整说明见
[studio/README.md](</D:/AutoPass/studio/README.md>)。