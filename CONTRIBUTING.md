# 一起改进 MT4 Trade Journal

## 反馈使用问题

先在 [Issues](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues) 看看有没有相同问题，再提交脱敏复现步骤、预期结果、实际表现与版本。反馈内容公开，请只用虚构数据。不要附真实截图、交易文件、缓存或日志。

## 提交修改

1. 在 GitHub 上 Fork，基于 main 建分支。请先确认 Git 作者名和邮箱可以公开。
2. 使用 Node.js 22 或更新版本。在 src 修改插件源码，在 tests 添加虚构数据用例。运行 `npm test`，无需安装 npm 依赖。不要直接编辑生成的 main.js。
3. 改动采集器时，在本地 MetaEditor 编译 mt4/MT4JournalBridge.mq4，用独立测试库和模拟数据验证。保持交易只读、无遥测。不要提交编译产物和日志。
4. 新文件需要加入 .gitignore 的允许清单及 package-release.py 的 SOURCES。检查暂存内容，确保没有私密信息。提交 Pull Request，写明变更原因、相关 Issue 和测试结果。

## 维护者发布

- 保持 manifest.json、package.json、package-lock.json、versions.json 和安装说明的版本一致。更新发布说明，注明采集器是否也需要更新。
- 在干净检出中运行 `npm run package` 和 `python3 tests/test_package.py`。默认仅生成插件文件与源码包。Windows 可分别运行 `npm test`、`py -3 package-release.py` 和 `py -3 tests/test_package.py`。
- 采集器不变时，使用上一版已核对的 .ex4。若需重新编译，将公开源码单独复制到无个人信息的空目录，用 MT4 的 MetaEditor 编译，检查 0 errors、0 warnings 和产物来源。核对隐私后，在该目录用 `shasum -a 256 MT4JournalBridge.ex4 MT4JournalBridge.mq4` 更新仓库的 mt4/bridge.sha256。每次编译的二进制可能不同，需审查该摘要变更，不能从未知文件自动更新。
- 运行 `python3 package-release.py --bridge /path/to/MT4JournalBridge.ex4`。源码和二进制均须匹配仓库内的校验值。核对桌面 ZIP 的七个文件，其中 mt4 只放 .ex4，source 只放 .mq4。禁止加入配置、缓存、账户、交易记录、图片、编译日志或本机路径。
- 在通过核验的提交上创建与版本完全相同的标签，不加 v。GitHub Release 只上传 dist/版本号/ 中的八个附件，包括插件三件套、.ex4、.mq4、SHA256SUMS.txt、MT4-Trade-Journal.zip 和内容相同的 MT4-Trade-Journal-Mac.zip。插件中的链接按版本定位，请保留历史附件。
- 正式发布后匿名下载并比对校验值。确认 Obsidian 社区已更新。MT4 采集器若有变更，须明确说明手动替换和重新挂载的步骤。

### Planning snapshot

Bridge 1.05 adds optional planning data to schema 1. Disconnected or stale feeds produce null. The chart symbol, bid/ask timestamp, tick size/value, volume limits, account equity, balance, margin, stop-out mode, last closed H1 ATR and selected AccountFreeMarginCheck results are local only. No order operations or remote calls. An unavailable quote must never block existing journal ingestion. Test with fictional records and keep account caches out of the repository.
