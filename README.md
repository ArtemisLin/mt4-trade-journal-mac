# MT4 Trade Journal

Keep one Markdown journal per trading day and account. Review individual trades with H1, H4 and D1 chart replay. Works with Obsidian for Windows and macOS and a read-only MetaTrader 4 companion on the same computer. The interface is in Chinese.

**Windows 和 macOS 共用一套插件。** 模拟和实盘分开归档，一天一篇，每笔订单下都能写复盘。社区安装后，首次启用会打开「连接 MT4」引导。

[下载 MT4 采集器（.ex4，免编译）](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4JournalBridge.ex4) · [完整安装包](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal.zip) · [English installation](#installation) · [反馈](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues/new/choose)

## 0.19.1 · 复盘复制与标签修复

在交易日记的实时阅览中，复制和粘贴复盘文字时会过滤隐藏的订单标记。剪切或替换选区边缘的文字时，原订单的隐藏标记会保留。若一次选中了多段文字和中间的订单边界，请分段编辑。

旧日记中，复盘区夹带的独立结束标记不再阻止切换标签或同步。插件只在解析时跳过可确认的多余标记，保留原文。若订单确实交叉、起始标记缺失或归属不明，插件仍会暂停写入。

## 0.19.0 · 逐笔交易标签

在日记里点净盈亏旁的「＋ 打标签」，选择「遵守交易系统」或「违反交易系统」。点已选标签可以修改或清除。只有自己标记过的订单才会归类。

| 执行情况 | 净盈利 | 净亏损 |
| --- | --- | --- |
| 遵守交易系统 | 合格的盈利 | 合格的亏损 |
| 违反交易系统 | 危险的盈利 | 需要纠正的亏损 |

持仓期间可先标记执行情况。平仓后按含佣金和隔夜费的净额归类，显示为 0.00 的订单单列为持平。跨日交易请在开仓日的原订单旁标记。标签按账号、票号和开仓时间分开保存。同步时会更新净额和对应标签，保留手写复盘。请通过标签按钮修改，并在备份时保留插件的 data.json。

「统计与研究 → 交易标签」沿用当前账号、品种和日期筛选，展示各类平仓笔数与净额。点击类别或「未标记」，再选订单即可回到对应日记。原有的胜率和累计盈亏仍包含未标记的平仓。

## 0.18.0 · 首次连接与自动诊断

1. **选择终端**　打开 MT4，在向导中点「查找 MT4 终端」。若未找到，从 MT4 的「文件 → 打开数据文件夹」复制本机路径，粘贴后点「检查路径」。查找只检查文件位置。
2. **安装采集器**　用「去安装」查看放置位置，用「去挂载」查看图表操作。向导会检测所选目录的变化。已有采集目录可以跳过这一步。点「连接」后才会导入该目录的全部账号。记录在库中明文保存，请留意云同步。
3. **检查连接**　查看每个终端的最近快照、问题和下一步。连接正常时无需下单验证。报价暂缺不影响日记同步。修复后按设定间隔自动检查，也可点「重新检查」。

老用户从工作台「更多 → 连接与诊断」进入。状态栏提示异常时，点击即可查看原因。展开「目录与同步选项」可停止该目录的同步，已保存的日记和账号缓存会保留。

## 0.17.0 · 从开仓计划到平仓复盘

点击 Obsidian 最左边的**计算器图标**，直接打开「开仓计算」。顶部只有「开仓计算」和「统计与研究」。从计算页底部的「已存记录」对照实际成交，从「更多」进入盲回看练习。焦点在标签上时也能用左右方向键切换。还未识别账号时，先按提示连接 MT4。

**风险试算**随输入逐步显示。已知手数和合约时，先看价格变动 1 对本单的影响。填好止损价后查看预计亏损和净值占比。补上止盈价后再显示预计盈利、盈亏比及保本胜率。清空价格会隐藏相关结果。

**手数对比**中，点击其他手数所在行即可试算，保留原来的价格、文字和预算。预算模式会切换到「手数算风险」，超过预算仍会提示。手填的保证金只对原手数有效。试算不会保存计划或操作 MT4。

**计划与实际**在成交关联后显示于日记计划卡和「已存记录」，同步时也会写入订单的自动区域。差值为实际减计划。手数有偏差的订单可在「已存记录」核实后手动关联。多单合并手数并以手数加权计算入场均价，止损和止盈不同则标记「多档」。

止损、止盈取首次采到持仓时的值，可能已被修改。只有平仓历史时显示「未采集」。风险估算沿用计划中的合约和每手预留费用，按各单成交价及首次采到的止损逐单计算。缺少记录、未设止损或止损已越过入场价时不推算。实际净盈亏和 R 仅在关联订单全部平仓后显示，R 仍按计划风险计算。

在「统计与研究 → 按交易决策统计」展开「计划与实际」，查看手数一致率、手数增加或减少时的净盈亏及采集到的止损调整次数。统计范围限于当前筛选内已完整平仓的关联计划。手数一致率只比较数量。

**开仓计划核对卡**会显示在日记实时预览、阅读视图和「已存记录」里。先看品种、方向和记录时间，再核对手数、入场价、止损（SL）和止盈（TP）。点任一数字可复制纯数值，插件不会下单。观察记录不提供复制操作。

下方分行显示风险、入场依据、失效条件、当时的想法及调整条件。「账户、仓位与测算依据」可展开查看净值、预算、点差、保证金和 ATR。旧计划按原文排版，不用重新保存。切到源码模式可查看原始编号和 Markdown，日记跳转和附图保留。

**编辑计划**可以调整手数、入场价、止损和止盈。金额、占比、盈亏比和保本胜率会即时重算。只改手数会保留原来的三个价格。保存会更新日记与「已存记录」，原始时间、文字和附图保留。再次编辑时可展开查看上次修改前的参数。取消或关闭不会保存，也不会修改 MT4 订单。

试算沿用记录时的净值、点差、费用与合约。原先按预算反推的手数在编辑中按明确填写的手数计算。手数或入场价改变后，原开仓保证金和强平价失效，请重新核对。已关联、已放弃或已验证的计划保留原记录。在 Markdown 中单独修改手数或价格后，点「编辑计划」核对并保存，才会更新插件存档。

**预计强平**在「开仓计算」的交易参数下方。填好方向、入场价和新增手数，先看大号报价。点「填止损价比较」可跳到止损输入框。填好后，卡片显示预计触发顺序和价差。若可能先强平或两者接近，会标红提醒。

- 「手数对比」突出本次手数。未填止损时显示预计强平价和价格涨 1 时的净值变化。填好后显示触发顺序、本单止损估亏和占净值比例。
- 「计算依据」显示强平线、保证金、触发净值、开仓后仓位和估算前提。缺少参数时会自动展开，可手动补填。
- 保存计划或观察时会把当时的估算写进日记。

**准备开单**时，点「保存开仓计划」。这会保留此刻的价格、手数、测算和想法，之后可以对照实际成交。**只想留个样本**时，点「存为观察」。观察不关联订单，也不计入胜率。两种保存都会写日记，都不会向 MT4 下单。只试算、不保存时，切换页面或账号会保留各自的草稿，关闭窗口后清空。

**切换账号**后，插件收到新账号的已连接快照，就会在日记目录下建立独立文件夹。没有成交或只有入金时，目录可以是空的。切回旧账号会复用原文件夹，历史记录保留。

**今日日记**按当前账号和日记日期打开。没有开仓、平仓、订单修改或主动保存的记录时，工作台显示「今日暂无日记」。单独入金、出金或打开计算器不会创建空白日记。已有日记可直接打开。

**手动试算**时，先填入场价、止损和手数。展开「账户、持仓与合约」补全标出的项目，空仓的方向填 0。费用、保证金与限额可进一步展开。输入止盈价后能看到盈亏比，补齐必要信息后可以保存。

1. 选择账号，先核对品种、净值、原有多空手数、报价时间和币种。切换账号、休市、断线或未获取新报价时，可对照交易终端手填。保存前若已换价，点「刷新报价」核对。手动改过的计划入场价会保留。
2. 净值和规格齐全时，填方向、入场价、手数和止损就能看到估亏。补上止盈可看盈亏比并保存。在「手数算风险」中填写新增手数，或选「预算算手数」按自己设定的净值百分比向下取整。预算不足最小手数时可以记观察。允许手动记录超预算的判断，插件不会向交易平台发送指令。
3. 按实际可成交的两侧报价填写。做多按 Ask 进、Bid 出，做空按 Bid 进、Ask 出。每手价格变化 1 的盈亏按最小跳动价值除以最小跳动价格计算。手填模式请核对账户币种与换算。例如 0.01 手预计另付 0.20 账户货币单位，每手额外成本就填 20。这里合计另收佣金、预计隔夜成本和滑点预留，已含的点差不要再扣。
4. 记录你看到了什么、什么情况会推翻判断、此刻的想法和预先允许的调整。策略、周期、把握、预计持仓时长和入场有效期可选。保存后当天日记会出现原始计划。勾选存图时尝试用本机已收行情重绘，不含手画线。无行情时仍保留文字。
5. 在「已存记录」里核对订单。新鲜快照下，自动关联要求账号、品种、方向、时间、手数、价格均匹配且候选唯一。手填、同秒、历史补录、歧义或拆单请手动确认，必要时解除关联后重选。入场有效期默认 30 分钟，挂单可在保存前延长到 7 天。可以将多张订单归在同一计划下。同一订单只关联一份计划。
6. 平仓后，在「已存记录」对照原计划与结果。点「查找交易」定位原订单，在日记里直接写复盘、贴图，保留自动区域的隐藏标记。
7. 「统计与研究」默认筛选美元黄金（XAUUSD、GOLD 及常见后缀）。可选全部品种、单独代码或平仓日期。曲线纵轴显示金额或 R，横轴按平仓或计划结束顺序排列。移动鼠标或在曲线上按左右键可以逐笔查看。上半部分按订单计，包含所有已平仓买卖，平手计入总数，资金流水不计。净盈亏已含佣金和隔夜费。下半部分按计划计，同一决策的拆单全部平仓且均在筛选范围内后，才合计净额并除以最初计划风险得出 R。没有原始计划的旧交易不补算 R。回撤是选定区间按平仓顺序累积的金额，不含盘中浮亏。样本量和结果一起看。
8. 「盲回看」随机抽取有持仓时长的历史订单。只用入场时刻前已经完成的行情重绘，写下重新判断后再揭晓。新判断作为带时间的速记保存，不改原计划。

## 怎样看预计强平

- 强平价指在止损没有执行、所有仓位保持不变时，账户首次触及经纪商强平条件的估算报价。做多看 Bid，做空看 Ask。若预计先到止损，「计算依据」中会显示触及止损价时的预计净值。两者接近或可能先强平时会突出提醒。插件不监控实时风险，也不会下单或平仓。
- [MT4 强平方式](https://docs.mql4.com/account/accountstopoutmode)由经纪商设置。比例模式下，触发净值约等于开仓后总占用保证金乘以强平百分比。金额模式以可用保证金为准，假设浮盈浮亏全额计入，触发净值约等于总占用保证金加上强平金额。实际可用保证金算法不同的账户不适用。
- 自动试算使用同账户、同品种、同方向、同手数的 [MT4 现价试算](https://docs.mql4.com/account/accountfreemargincheck)，用快照净值减去预计剩余可用保证金来估计总占用。手改计划价会沿用快照保证金，并把旧仓浮盈浮亏调整到计划价。未取得对应手数时，可展开手填开仓后总占用，含已有仓位。完全手动时，净值填计划入场时的账户净值，强平方式和强平线需另填。手填参数只用于本次情景。
- 从计划入场时净值扣除新单点差和预留费用，再按开仓后净手数与每手价格变动金额推算。已有多空持仓按同品种合计，净仓为零时没有单一触发价。若净仓与新单反向，两条线在不同方向。另有其他品种持仓的快照不显示单品种强平价。
- 假设保证金、点差和每跳价值保持不变。跳空、滑点、动态保证金、隔夜费或任何仓位提前平仓都可能改变结果。首次触发不代表全仓清空，实际成交以经纪商为准。

## 追加本金后怎么看成绩

- 在「统计与研究」展开「账户资金」。这里列出所有品种的已同步记录，独立于上面的日记日期和品种筛选。每次余额变动都单列，入金和出金均不算一笔交易。信用调整也不进入胜率、净盈亏或回撤。
- 余额变动后，以变动前余额加本次流水作为新阶段的期初余额。阶段收益率按该阶段平仓净盈亏除以期初余额计算。若原有 200，追加 2,000，此后净赚 22，则该阶段收益率为 1%。早期盈亏和回撤仍保留。
- 「最近资金变动后」只显示在最近一次余额变动之后平仓的日记订单，按 MT4 服务器秒数划分。同一秒存在多笔资金变动或平仓时，不猜先后。点「日记区间」回到全部日记日期。
- 仅统计已实现收益，未平仓浮盈亏另看 MT4 净值。未平仓跨过资金变动、阶段没有平仓或期初余额非正时，相关百分比留空。缺少初始流水、没有可核对的余额、发生信用调整或对账不平时，显示已同步流水，不推算阶段收益率。余额流水也可能包含经纪商调账。
- 日记起始日前可见的历史会在本地按账号保留核对所需的票号、类型、时间和金额，不补写日记，也不改变日记中的胜率或样本数。MT4 只导出已加载的历史，余额核对通过也不能保证历史绝对完整。

## 手数核对与单笔复盘

同一账号、同一品种至少有 5 笔已平仓日记时，取最近至多 20 笔的手数中位数。新增手数达到中位数 10 倍时提示核对，手数由你填写和决定。统计范围内有多笔亏损，且最大一笔占总亏损金额至少一半时，曲线下方提供「复盘这笔」入口。

### 估算边界

- 采集器 1.05 在报价、新鲜的服务器时差和合约参数均可用时，提供挂载品种的净值、余额、保证金、报价、最小手数、每跳价值和最近已收 H1 的 ATR(14)。1.04 仍能同步交易，计划改用手填。未挂载的品种需要切换图表或手工核对。
- 「仓位变化与压力测试」只显示 MT4 在当前报价下对相应方向和手数返回的可用金额。采集器查询最小手数起若干常用步长，匹配不到时显示未取得，不按手数线性外推。保证金不足、强平、滑点、跳空、汇率及隔夜费用变化都可能改变实际结果。
- 新单止损情景以当前净值为起点，原有仓位保持不动，点差固定。假设多空可同时持有，不适用于自动净额冲销。仅算本品种，未假定其他仓位会同时止损。压力测试单独展示不平仓时的假设盈亏。保本胜率只适用于按目标止盈或按计划止损两种结果。
- 盘后可在「逐笔查看」计算连续完整分钟内的 MAE 和 MFE，按价格单位显示。单张平仓单有预计持仓时长时可验证原计划。手动选择观察时段可验证假设已成交的纸上记录。仅支持本机已有的最多 7 天 M1，按 Bid 记录，空单用计划点差估算 Ask。首尾不完整分钟、行情缺口或同分钟同时触及两价无法可靠判断先后。此功能不模拟真实撮合。
- 数据留在本机。日记、截图、计划索引、主观想法与账户信息可能随库或插件目录同步。升级时保留 data.json 和日记，备份两者。分享时只分享干净安装包，切勿打包自己的插件目录或日志。


## 安装

需要同一台电脑上的 Obsidian 桌面版和 MT4。建议先用未开启云同步的测试库和模拟账号。1.04 仍能同步原日记。要自动读取仓位和试算参数，请更新并重新挂载 1.05。

### 1. 在 Obsidian 启用

在第三方插件中搜索 [MT4 Trade Journal](https://community.obsidian.md/plugins/metatrader-journal-mac)，安装并启用。若已装好，直接进行第 2 步。首次连接引导可随时从「设置 → MT4 Trade Journal → 连接 MT4 与诊断」或命令面板重新打开。

手动安装时，解压完整 ZIP，把 metatrader-journal-mac 文件夹放进库内的 .obsidian/plugins/，确认 main.js、manifest.json 和 styles.css 在该文件夹内。重启 Obsidian 并启用。Windows 可在资源管理器中显示隐藏的项目，Mac 可按 Command + Shift + . 显示隐藏文件。为保持旧版更新兼容，插件 ID 和仓库名仍保留 mac 后缀。

### 2. 在 MT4 挂载只读采集器

1. 在向导的「安装采集器」页点击「下载 MT4JournalBridge.ex4」。若使用完整 ZIP，解压后取 **mt4** 文件夹里的同名文件。保存即可，无需双击或编译。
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

可以粘贴 MT4 数据文件夹、MQL4、MQL4/Experts、MQL4/Files 或实际 MT4JournalBridge 目录。请使用本地路径，Windows 不接受 UNC 网络共享或相对路径。若始终显示「等待第一份快照」，先检查图表上的 EA、MT4 登录状态和导出目录中是否出现 mt4-journal- 开头的 JSON 文件。

## 日常使用

- 两端运行时默认每 2 秒检查一次。点击「重新检查」或侧栏「立即同步」可手动核对。只切换账号时，登录中的账号才有新快照，其他账号保留缓存。切换后确认图表上的采集器仍在运行。
- 首次导入默认从第一份快照的服务器日期开始。要补历史，先让 MT4 的 Account History 显示相应日期，设置「首次导入起始日」。采集器默认回看 30 天，受终端已加载的历史范围限制。无需为了测试而下单。
- 在「交易日志」里按账号和日期找笔记。没有交易活动的日期不自动建档。跨日平仓链接回开仓日的订单。写在订单下的手记区，保留自动区域的隐藏标记。
- 平仓后，在实时预览或阅读视图查看 H1、H4、D1 回放。行情齐全时会生成复盘图。按每组第一次变更起算，5 分钟内的止盈和止损修改算一组。历史图根据本机行情重绘，无法还原当时的屏幕、缺失的行情或采集间隔内未记录的操作。
- 「停止同步」会移除选中的连接，保留日记与本地缓存。在 MT4 移除采集器后才会停止生成导出文件。

## 更新与隐私

0.9.3 至 0.18.0 可以原地升级，保留已有目录、缓存和日记。手动更新时请先备份，退出 Obsidian 后仅替换三个插件文件，保留 data.json。仅 0.9.2 早期试用者要先把插件目录 mt4-trade-journal-mac 更名为 metatrader-journal-mac，若目标目录已存在请勿覆盖。不要同时启用两份。

- 免费，无需插件账号、密码、付费服务或 API。插件和采集器不上传交易数据、不收集遥测、不执行交易。用户主动点击下载或文档链接时，浏览器会访问 GitHub。MT4 自身仍要连接经纪商。
- 插件访问库外文件的用途是查找明确的 MT4 目录、读取所选目录的 JSON 交易快照与回放文件，以及在回放缺少行情时读取同一终端相应服务器的 .hst 行情。采集器在 MT4 数据目录写入本地文件，不导出订单备注。
- 账号、服务器、经纪商、终端标识、交易、资金流水、盈亏、本地路径和图表可能以明文保存在 MT4 导出目录、插件缓存与笔记里。日记文件夹含完整账号。独立的云同步和备份软件可能复制这些文件，卸载不会自动清理它们。请勿公开截图、日志、缓存或真实订单。
- [提交反馈](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues)时请用虚构数据。欢迎通过 [Pull Request](./CONTRIBUTING.md) 参与开发。

## Installation

1. Use a local test vault without cloud sync and a demo account. Install **MT4 Trade Journal** from the Obsidian community directory on Windows or macOS. Alternatively, extract the [desktop ZIP](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4-Trade-Journal.zip) into a temporary directory and place its metatrader-journal-mac folder under .obsidian/plugins/ in your vault. Restart Obsidian and enable the plugin.
2. The community installer installs only the Obsidian files. Download [MT4JournalBridge.ex4](https://github.com/ArtemisLin/mt4-trade-journal-mac/releases/latest/download/MT4JournalBridge.ex4) from the connection guide or use the file in the ZIP's mt4 folder. In MT4 select **File → Open Data Folder**. Copy the file into MQL4/Experts. No compilation is needed. Bridge 1.04 still supports fill imports. Attach 1.05 for the account and pricing snapshot. The full offline ZIP includes the matching binary.
3. Under **View → Navigator**, refresh **Expert Advisors** and attach the bridge to a chart without another EA. Keep the chart open. No live trading permission, DLL imports or WebRequest access are required.
4. Open **设置 → MT4 Trade Journal → 连接 MT4 与诊断**. Select **查找 MT4 终端** to list terminals, then **连接** beside the desired directory. Discovery alone does not import orders. For portable installations, paste the absolute local data folder path from File Explorer or Finder.

To verify a download, compare its SHA-256 digest with SHA256SUMS.txt from the same release. If your terminal rejects the prebuilt file, copy the source/MT4JournalBridge.mq4 file from the ZIP into MQL4/Experts, compile it with your terminal's MetaEditor, then refresh and attach the bridge. The plugin never installs or runs external software.

## Usage

The plugin checks for changes every two seconds by default. Select an account in the sidebar and use **立即同步** to sync now. Imports start on the first snapshot's server date by default. To import older orders, first load account history in MT4 and set **首次导入起始日**. The default lookback is 30 days.

Write below each order in its review area. Use Reading view or Live Preview for H1, H4 and D1 chart replay after a trade closes. Missing local history can limit replay. A single terminal updates only its currently connected account. Removing a connection retains existing notes and cached records.

## Privacy and external files

The plugin is free. No plugin account, payment, telemetry or automatic downloads are required. Clicking the download or documentation links opens GitHub. MT4 connects to your broker independently. The read-only companion writes local account and order files. The plugin checks common MT4 folders on request, imports JSON for all accounts in selected folders outside the vault, and may read local MT4 history (.hst) to reconstruct charts. Account numbers, order details, paths and images can persist in plain text. Review backup and sync settings before connecting. Use fictional examples for public bug reports.

## Development

Use Node.js 22 or later. Run npm test to build and test. No third-party npm dependencies are needed. For a source build run python3 package-release.py on macOS or py -3 package-release.py on Windows. To package a full release, pass --bridge with the path to the reviewed MT4JournalBridge.ex4. See [CONTRIBUTING.md](./CONTRIBUTING.md).

Gu Yu · [MIT License](./LICENSE)
