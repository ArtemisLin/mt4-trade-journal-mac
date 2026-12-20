# MT4 Trade Journal

Keep one Markdown journal per trading day and account. Review individual trades with H1, H4 and D1 chart replay. Works with Obsidian for Windows and macOS and a read-only MetaTrader 4 companion on the same computer. The interface is in Chinese.

**Windows 和 macOS 共用一套插件。** 模拟和实盘分开归档，一天一篇，每笔订单下都能写复盘。社区安装后，首次启用会打开「连接 MT4」引导。

[下载 MT4 采集器（.ex4，免编译）](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4JournalBridge.ex4) · [完整安装包](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal.zip) · [English installation](#installation) · [反馈](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues/new/choose)

## 安装

需要同一台电脑上的 Obsidian 桌面版和 MT4。建议先用未开启云同步的测试库和模拟账号。**已在 MT4 使用采集器 1.04 的用户无需重装。** 从社区更新插件即可。

### 1. 在 Obsidian 启用

在第三方插件中搜索 [MT4 Trade Journal](https://community.obsidian.md/plugins/metatrader-journal-mac)，安装并启用。若已装好，直接进行第 2 步。首次连接引导可随时从「设置 → MT4 Trade Journal → 连接 MT4」或命令面板重新打开。

手动安装时，解压完整 ZIP，把 metatrader-journal-mac 文件夹放进库内的 .obsidian/plugins/，确认 main.js、manifest.json 和 styles.css 在该文件夹内。重启 Obsidian 并启用。Windows 可在资源管理器中显示隐藏的项目，Mac 可按 Command + Shift + . 显示隐藏文件。为保持旧版更新兼容，插件 ID 和仓库名仍保留 mac 后缀。

### 2. 在 MT4 挂载只读采集器

1. 在引导页点击「下载 MT4JournalBridge.ex4」。若使用完整 ZIP，解压后取 **mt4** 文件夹里的同名文件。保存即可，无需双击或编译。
2. 在 MT4 点 **File → Open Data Folder**（打开数据文件夹）。把 **MT4JournalBridge.ex4** 复制到这里的 **MQL4/Experts** 文件夹。请使用准备连接的那个 MT4 终端。
3. 点 **View → Navigator**（导航器），右键 **Expert Advisors → Refresh**（刷新）。将 **MT4JournalBridge** 拖到一张没有其他 EA 的常用图表，点确定。保持这张图表打开。无需开启 AutoTrading、Allow live trading、DLL 或 WebRequest。

**刷新后找不到？** 确认复制的是解压后的文件，放在当前终端的 MQL4/Experts 下。检查文件名有没有多余的后缀，再重启 MT4。插件不会自动安装或运行外部程序。

<details>
<summary>可选 · 查看源码、自行编译或核对下载文件</summary>

如果终端提示版本不兼容，或希望自行构建，可下载 [MT4JournalBridge.mq4 源码](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4JournalBridge.mq4)，也可取完整 ZIP 中 source 目录下的同名文件。只需安装一种版本。把源码放到 MQL4/Experts，用该终端的 MetaEditor 打开这份副本并点击 Compile。确认 0 errors 后，刷新导航器再挂载。

从同一版本的 [发布页](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases) 下载 SHA256SUMS.txt，可核对各附件。进入下载目录后，Windows PowerShell 运行 `Get-FileHash .\MT4JournalBridge.ex4 -Algorithm SHA256`，macOS 终端运行 `shasum -a 256 MT4JournalBridge.ex4`。比对对应文件名旁的 64 位摘要。不同则先不要使用。自行编译的结果可能不同。

</details>

### 3. 选择要连接的终端

登录模拟账户。采集器会在 MT4 数据文件夹下创建 MQL4/Files/MT4JournalBridge。回到引导页，点「查找 MT4 终端」，核对路径，点目标目录旁的「连接」。查找本身不读取订单，连接后会导入该目录中的全部账号。多个终端可逐个添加。

| 平台 | 自动查找位置 | 没找到时 |
| --- | --- | --- |
| Windows | 当前用户 %APPDATA% 下的 MetaQuotes/Terminal 各实例，以及常见 MetaTrader 4 安装目录 | 在 MT4 中点 File → Open Data Folder，在资源管理器地址栏按 Ctrl+L、Ctrl+C，粘贴到引导页。便携版和券商定制版也适用。 |
| macOS | 当前用户 Library/Application Support 下的常见 MT4 Wine 目录 | 在 Finder 选中实际数据文件夹，按 Option+Command+C 复制 Mac 路径。不要粘贴 Wine 内的盘符路径。 |

可以粘贴 MT4 数据文件夹、MQL4、MQL4/Experts、MQL4/Files 或实际 MT4JournalBridge 目录。请使用本地路径，Windows 不接受 UNC 网络共享或相对路径。若始终显示「等待采集」，先检查图表上的 EA、MT4 登录状态和导出目录中是否出现 mt4-journal- 开头的 JSON 文件。

## 日常使用

- 两端运行时默认每 2 秒检查一次。点击「检查连接」或侧栏「立即同步」可手动核对。只切换账号时，登录中的账号才有新快照，其他账号保留缓存。切换后确认图表上的采集器仍在运行。
- 首次导入默认从第一份快照的服务器日期开始。要补历史，先让 MT4 的 Account History 显示相应日期，设置「首次导入起始日」。采集器默认回看 30 天，受终端已加载的历史范围限制。无需为了测试而下单。
- 在「交易日志」里按账号和日期找笔记。没有交易活动的日期不自动建档。跨日平仓链接回开仓日的订单。写在订单下的手记区，保留自动区域的隐藏标记。「记一句」可用 Ctrl+Enter 或 Command+Enter 保存。
- 平仓后，在实时预览或阅读视图查看 H1、H4、D1 回放。行情齐全时会生成复盘图。按每组第一次变更起算，5 分钟内的止盈和止损修改算一组。历史图根据本机行情重绘，无法还原当时的屏幕、缺失的行情或采集间隔内未记录的操作。
- 「停止同步」会移除选中的连接，保留日记与本地缓存。在 MT4 移除采集器后才会停止生成导出文件。

## 更新与隐私

从社区版 0.9.3 或 0.10.0 原地更新即可，保留已有目录、缓存和日记，无需更换采集器 1.04。手动更新时请先备份，退出 Obsidian 后仅替换三个插件文件，保留 data.json。仅 0.9.2 早期试用者要先把插件目录 mt4-trade-journal-mac 更名为 metatrader-journal-mac，若目标目录已存在请勿覆盖。不要同时启用两份。

- 免费，无需插件账号、密码、付费服务或 API。插件和采集器不上传交易数据、不收集遥测、不执行交易。用户主动点击下载或文档链接时，浏览器会访问 GitHub。MT4 自身仍要连接经纪商。
- 插件访问库外文件的用途是查找明确的 MT4 目录、读取所选目录的 JSON 交易快照与回放文件，以及在回放缺少行情时读取同一终端相应服务器的 .hst 行情。采集器在 MT4 数据目录写入本地文件，不导出订单备注。
- 账号、服务器、经纪商、终端标识、交易、资金流水、盈亏、本地路径和图表可能以明文保存在 MT4 导出目录、插件缓存与笔记里。日记文件夹含完整账号。独立的云同步和备份软件可能复制这些文件，卸载不会自动清理它们。请勿公开截图、日志、缓存或真实订单。
- [提交反馈](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues)时请用虚构数据。欢迎通过 [Pull Request](./CONTRIBUTING.md) 参与开发。

## Installation

1. Use a local test vault without cloud sync and a demo account. Install **MT4 Trade Journal** from the Obsidian community directory on Windows or macOS. Alternatively, extract the [desktop ZIP](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal.zip) into a temporary directory and place its metatrader-journal-mac folder under .obsidian/plugins/ in your vault. Restart Obsidian and enable the plugin.
2. The community installer installs only the Obsidian files. Download [MT4JournalBridge.ex4](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4JournalBridge.ex4) from the connection guide or use the file in the ZIP's mt4 folder. In MT4 select **File → Open Data Folder**. Copy the file into MQL4/Experts. No compilation is needed. Skip this and the next step if bridge 1.04 is already attached.
3. Under **View → Navigator**, refresh **Expert Advisors** and attach the bridge to a chart without another EA. Keep the chart open. No live trading permission, DLL imports or WebRequest access are required.
4. Open **设置 → MT4 Trade Journal → 连接 MT4**. Select **查找 MT4 终端** to list terminals, then **连接** beside the desired directory. Discovery alone does not import orders. For portable installations, paste the absolute local data folder path from File Explorer or Finder.

To verify a download, compare its SHA-256 digest with SHA256SUMS.txt from the same release. If your terminal rejects the prebuilt file, copy the source/MT4JournalBridge.mq4 file from the ZIP into MQL4/Experts, compile it with your terminal's MetaEditor, then refresh and attach the bridge. The plugin never installs or runs external software.

## Usage

The plugin checks for changes every two seconds by default. Select an account in the sidebar and use **立即同步** to sync now. Imports start on the first snapshot's server date by default. To import older orders, first load account history in MT4 and set **首次导入起始日**. The default lookback is 30 days.

Write below each order in its review area. Use Reading view or Live Preview for H1, H4 and D1 chart replay after a trade closes. Missing local history can limit replay. A single terminal updates only its currently connected account. Removing a connection retains existing notes and cached records.

## Privacy and external files

The plugin is free. No plugin account, payment, telemetry or automatic downloads are required. Clicking the download or documentation links opens GitHub. MT4 connects to your broker independently. The read-only companion writes local account and order files. The plugin checks common MT4 folders on request, imports JSON for all accounts in selected folders outside the vault, and may read local MT4 history (.hst) to reconstruct charts. Account numbers, order details, paths and images can persist in plain text. Review backup and sync settings before connecting. Use fictional examples for public bug reports.

## Development

Use Node.js 22 or later. Run npm test to build and test. No third-party npm dependencies are needed. For a source build run python3 package-release.py on macOS or py -3 package-release.py on Windows. To package a full release, pass --bridge with the path to the reviewed MT4JournalBridge.ex4. See [CONTRIBUTING.md](./CONTRIBUTING.md).

Gu Yu · [MIT License](./LICENSE)
