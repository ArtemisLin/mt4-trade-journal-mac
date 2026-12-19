# MT4 Trade Journal

Turn MetaTrader 4 orders into daily Markdown notes with in-note chart replay. For macOS desktop, with a Chinese interface. A separate, read-only MT4 Expert Advisor (EA) is required for live imports.

**一个账户一天一篇日记，每笔订单下都能直接写复盘。** 只有开仓、平仓或观察到订单变更的日期才自动建档。模拟和实盘分文件夹，跨日平仓会链接回开仓时的复盘。支持 H1、H4、D1 回放。

[下载 Mac 最新版 ZIP](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal-Mac.zip) · [查看更新](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases) · [反馈问题](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues/new/choose) · [参与开发](./CONTRIBUTING.md)

[中文安装说明](#安装) · [English installation](#installation) · [Usage](#usage)

## 先看隐私与权限

- 这套工具免费，无需注册插件账户、输入交易密码或配置 API。使用时需要本机 MT4 已连接自己的交易账户。采集器只读交易，不下单、不改仓。插件和采集器均不提供联网、遥测、云端分析或自动安装功能。MT4 自身仍需连接经纪商。
- 首次启用不会搜索 MT4。手动指定采集目录后，插件读取其中各账号的交易快照和行情 JSON。点击“自动发现并导入”会检查 Mac 用户目录下 Library/Application Support 中常见的 MT4/Wine 路径，并连接找到的目录。**每个连接的目录中所有账号都会导入。** 只想试用一个账号时，请使用只有测试数据的独立 MT4 环境。
- 为补齐回放数据，插件可能读取同一 MT4 数据目录中 history 下相应服务器与品种的本地 .hst 行情。采集器在 MQL4/Files/MT4JournalBridge 中写入快照、行情与观察时间等文件，不读取交易密码，不导出订单备注。
- 账号、服务器、经纪商、终端标识、币种、订单和盈亏等信息保存在本地。插件缓存 data.json 还包含本机路径。日记的文件夹名含完整账号，图表和文件名也可能暴露交易信息。别名只影响部分显示。
- 这些文件没有额外加密。Obsidian Sync、第三方同步插件、网盘和备份软件可能独立复制它们。建议先用未开启同步的本地测试库和模拟账户。停止同步或卸载不会清除已有记录。

**Privacy in English.** No plugin account, fees, telemetry, network requests, or trading commands. MT4 itself connects to your broker. The companion writes account and order data to the local MT4 export folder. The plugin reads JSON there and may read local MT4 history (.hst) outside the vault to reconstruct charts. Optional discovery checks common macOS Wine paths and imports all accounts found. Notes, charts, local paths and the plugin cache can contain sensitive information in plain text. Check any independent sync and backup services.

## 安装

需要 Mac、Obsidian 桌面版和同一台电脑上的 MetaTrader 4、MetaEditor。当前仅支持 macOS。先在空库内测试。已有同类插件时避免两个插件同时写同一目录。

### 1. 安装 Obsidian 插件

**拿到试用包**　解压 ZIP。在 Finder 打开测试库根目录，按 Command + Shift + . 显示隐藏文件。把解压后的整个 metatrader-journal-mac 文件夹复制到 .obsidian/plugins/ 下。没有 plugins 文件夹就新建。最终路径应为 .obsidian/plugins/metatrader-journal-mac/main.js，同级有 manifest.json 和 styles.css。重开 Obsidian，进入「设置 → 第三方插件」，确认信任后启用 MT4 Trade Journal。

**通过社区安装**　仅在插件正式上架后适用。在 Obsidian 里搜索并安装 MT4 Trade Journal。社区安装只包含 Obsidian 端，仍要手动完成下一步。

### 2. 安装 MT4 采集器

1. 使用试用包的 mt4/MT4JournalBridge.mq4，或从对应版本的项目仓库下载 [MT4JournalBridge.mq4](./mt4/MT4JournalBridge.mq4) 原始文件。不要把网页另存成源代码。
2. 在 MT4 点 File → Open Data Folder，进入 MQL4 → Experts，将上述 .mq4 文件复制进去。用本机 MetaEditor 打开刚复制的文件，点击 Compile（F7），确认编译结果为 0 errors。
3. 回到 MT4，点 View → Navigator。在左侧 Expert Advisors 上右键选择 Refresh。把 MT4JournalBridge 拖到常用且未挂其他 EA 的图表上。无需为它开启 AutoTrading、Allow live trading、DLL imports 或 WebRequest，也不用改动其他 EA 的设置。
4. 等待账号连接并收到行情。MT4 数据目录的 MQL4/Files/MT4JournalBridge 下应出现以 mt4-journal- 开头的 JSON 文件。保留这张图表，切换账号后检查采集器仍在运行。

### 3. 连接并核对

1. 在 Obsidian 的「设置 → MT4 Trade Journal」中保留空白日记模板，即可使用内置版。首次导入默认从第一份有效快照的服务器日期开始。要补历史，先设置「首次导入起始日」，并在 MT4 的 Account History 里加载所需日期。采集器默认回看 30 天，受终端已加载历史限制。
2. 点击「自动发现并导入」，或填入上一步 MQL4/Files/MT4JournalBridge 对应的 **Mac 绝对路径**。在 Finder 中选中目录，按 Option + Command + C 可以复制路径。不要填 Windows 盘符或 Experts 目录。
3. 从侧栏打开「MT4 交易日记」，核对账号和状态。两端运行时默认每 2 秒检查一次，也可点「立即同步」。只用一个 MT4 窗口切换账号时，当前账号才会更新，其他账号保留上次记录。
4. 先用已有模拟记录核对。交易日志下应有对应账号和日期，重复同步不应新增副本。没有交易时只显示账号，不生成空日记。无需为测试特意下单。

## 更新与反馈

**从 0.9.2 试用版升级到 0.9.3**　此次更新改了插件 ID。先停用旧版并退出 Obsidian，备份插件缓存与日记。将 .obsidian/plugins/ 下的 mt4-trade-journal-mac 更名为 metatrader-journal-mac，若新目录已存在请勿覆盖。按下方方法替换三个文件，再重新启用。不要同时运行两份。MT4 采集器不变。

手动安装的用户请从顶部固定链接下载最新版。退出 Obsidian 后，只替换插件目录中的 main.js、manifest.json 和 styles.css，保留本地 data.json 和日记。若发布说明提到更新 MT4 采集器，再用对应版本的源码重新编译，并在图表上重新加载。无需在每次更新时重新建立交易记录。

欢迎在 [Issues](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues) 反馈，也可以通过 [Pull Request](./CONTRIBUTING.md) 贡献改动。多人协作请使用虚构数据，提交前检查个人信息。

## 日常使用

在订单下面写入场依据、出场原因和下次计划。自动区域由插件更新，请将手记写在复盘区，保留隐藏标记。在实时预览或阅读视图中查看回放。源码模式会显示标记。

- 按 MT4 服务器日期归档。平仓时行情齐全可自动生成复盘图，保存在该账号的「截图」目录。历史回放由可用行情重绘，无法恢复当时屏幕或未采集的操作。历史数据不足时可能无图。
- 首次观察到的图表周期可手动修正。止盈和止损的变更从每组首条起算，5 分钟以内归为一组，保留每个可跳转的时刻。离线或采集间隔内的操作可能缺失。
- 停止使用时，在 MT4 图表移除本采集器，在 Obsidian 停用本插件。若要清理数据，请先备份手记，再分别检查采集目录、插件缓存和交易日志，尤其注意独立同步或备份中的副本。
- 反馈问题时请只提供版本、复现步骤和脱敏错误文字。不要发送真实截图、日志、data.json、终端目录或交易明细。

## Installation

MT4 Trade Journal runs on macOS with the desktop edition of Obsidian and a local MetaTrader 4 terminal. The interface is in Chinese. The plugin groups trades by account and server date, keeps personal notes beside each order and draws replay charts from local price data.

1. Start with a local test vault with sync off. Download the [Mac ZIP](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal-Mac.zip). Extract it and copy the entire `metatrader-journal-mac` folder into `.obsidian/plugins/` in your vault. Restart Obsidian and enable **MT4 Trade Journal** under **Settings → Community plugins**. If you installed the plugin from the community directory, skip this step.
2. In MT4, select **File → Open Data Folder**. Copy [MT4JournalBridge.mq4](./mt4/MT4JournalBridge.mq4) into `MQL4/Experts`. This separate companion is also included in the Mac ZIP. Open that copy in MetaEditor and select **Compile**. The community installer only installs the Obsidian files.
3. In MT4, open **View → Navigator**, refresh **Expert Advisors**, and attach **MT4JournalBridge** to a chart without another EA. Keep it open. The companion needs no live trading permissions, DLL imports or WebRequest access.
4. In the plugin settings, enter the absolute Mac path to `MQL4/Files/MT4JournalBridge` in the MT4 data folder. Connecting imports every account in that folder. Automatic discovery is optional and connects all folders it finds. Use a demo account first.

## Usage

Open the journal sidebar and select an account. Choose **立即同步** to sync now or let the plugin check automatically. By default, imports start on the first snapshot’s server date. To backfill, first load the relevant history in MT4 and set **首次导入起始日** to an earlier date. The companion exports the last 30 days by default.

Find your note under **交易日志** and write below an order in the review area. Keep the automatic section markers intact. Dates without trading activity stay empty unless you add a manual note. The journal preserves previous accounts when you switch terminals or logins. Only the connected account receives fresh data.

For closed trades, open Reading view or Live Preview and select H1, H4 or D1. The replay depends on local history. It cannot recover missing changes or reproduce a historical screen exactly. Recorded stop-loss and take-profit changes within five minutes of the first change in a group count as one adjustment.

Account numbers, order details, local paths and charts may be stored in plain text. Review sync and backup settings before connecting. For public bug reports, use invented examples and omit private files, account numbers, screenshots and logs.

## 从源码构建

使用 Node.js 22 或更新版本。无需下载第三方 npm 依赖。在项目根目录运行 npm test 完成构建与模拟测试。npm run package 需要 Python 3.9 或更新版本，会重新测试并在 dist 生成试用 ZIP 和三个社区发布附件。MT4 采集器需在 MetaEditor 中单独编译。插件不自动下载或安装采集器。

作者 Gu Yu · [MIT License](./LICENSE)
