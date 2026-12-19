# 一起改进 MT4 Trade Journal

## 反馈使用问题

先在 [Issues](https://github.com/ArtemisLin/mt4-trade-journal-mac/issues) 看看有没有相同问题，再提交脱敏复现步骤、预期结果、实际表现与版本。反馈内容公开，请只用虚构数据。不要附真实截图、交易文件、缓存或日志。

## 提交修改

1. 在 GitHub 上 Fork，基于 main 建分支。请先确认 Git 作者名和邮箱可以公开。
2. 使用 Node.js 22 或更新版本。在 src 修改插件源码，在 tests 添加虚构数据用例。运行 `npm test`，无需安装 npm 依赖。不要直接编辑生成的 main.js。
3. 改动采集器时，在本地 MetaEditor 编译 mt4/MT4JournalBridge.mq4，用独立测试库和模拟数据验证。保持交易只读、无遥测。不要提交编译产物和日志。
4. 新文件需要加入 .gitignore 的允许清单及 package-release.py 的 SOURCES。检查暂存内容，确保没有私密信息。提交 Pull Request，写明变更原因、相关 Issue 和测试结果。

## 维护者发布

- 保持 manifest.json、package.json、versions.json 和安装说明的版本一致。更新发布说明，注明采集器是否也需要更新。
- 在干净检出中运行 `npm run package`。核对 dist/release 下三项插件附件和 桌面 ZIP 内的六个文件。确保包内没有配置、缓存、账户数据、交易记录、图片、编译日志或本机路径。
- 在通过核验的提交上创建与版本完全相同的标签，不加 v。发布正式 GitHub Release，分别上传 main.js、manifest.json、styles.css、MT4JournalBridge.mq4 和 MT4-Trade-Journal.zip。另附同一 ZIP 的 MT4-Trade-Journal-Mac.zip 副本，保留旧下载链接。
- 发布后用未登录浏览器验证下载。Obsidian 社区版通过应用内更新获取插件版本。MT4 采集器有变更时，需用户自行更新和编译。
