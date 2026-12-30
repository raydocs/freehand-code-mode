# Freehand Code Mode

**把计算留在本地，把答案交给模型。**

把多个文件、命令或 MCP 返回值放在一个 JavaScript 步骤里处理。先筛选、合并、去重；输出太大时保留可回查的快照。适用于 macOS / Linux，Node.js 22+，不需要 npm 依赖。只读演示无需 Freehand、账号或 API Key。

[English](README.md) · [离线交互报告](docs/index.html) · [真实对照实验协议](docs/studies.md)

## 一分钟跑起来

```sh
git clone https://github.com/raydocs/freehand-code-mode.git
cd freehand-code-mode
node cli.js demo --html replay.html
```

双击 `replay.html`，切换中英文、任务、字节数、耗时和调用次数。报告完全离线，输出文件名必须是新文件。也可直接打开仓库里的 `docs/index.html`。要在其他目录使用，执行 `npm install -g .`，后续用 `fh-code` 代替 `node cli.js`。

![真实本地回放结果](docs/preview.png)

演示使用同一组 6 道合成任务，复查每个答案，计入失败重试、取回和读取经验的输出。A：逐个 cat；B：批读，超限后筛选重试；C：批读并折叠；D：额外读取并应用「已知关键词先筛选」；G：直接 grep，需全文时 cat。**这组题里 grep 最省**。数字是本地命令返回的字节，不是模型 token、价格或通用性能承诺。演示中的策略是固定脚本，不是模型自主决策。

## 用三个文件回答一个问题

两个系统都导出了失败任务，里面有重复项。每个负责人到底要处理几个？在仓库里运行：

```sh
node cli.js examples/triage.js examples/owners.json examples/jobs-a.json examples/jobs-b.json
```

结果是 Lin 2 个、Chen 1 个。按服务名和任务编号去重，每人最多展示 3 个样例。缺失文件时返回 `complete:false` 及 `errors`，避免将部分结果误报为全部。`errors` 下标以任务文件为准，不含第一个负责人文件。

## 什么时候用哪个入口？

| 情况 | 首选 |
|---|---|
| 少量文件、明确关键词 | 普通 Bash / grep |
| 想预估文件大小、选择方式 | `fh-code auto --plan -- file1 file2 file3`，只读元数据 |
| 先看结构再精读 / 读历史提交 | `fh-code auto -t -o -- src/` 提取声明与行号；`fh-code auto -t -n --rev HEAD~1 -- path/a.go:1-90` 直接读本地 Git 修订对象（不触发部分克隆懒拉取） |
| 批量读取、字面或正则匹配、限定行号 | `fh-code auto -t -n -- file1:1-40,120-180 file2:10-80` 或 `fh-code auto -t -n --regex ERROR -C 2 -- src/`（`-t` 输出可读纯文本，目录仅在 `--match`/`--regex`/`--outline` 下展开并跳过二进制/大文件；若 `file:A-B` 文件本身存在则按字面读取） |
| 沙盒禁 heredoc 时内联 JS | `fh-code -e 'return gather(args, p => fh.read(p))' a.js b.js`（同样支持 `--fold`） |
| 安全压缩超长会话上下文 | `fh-code compact --dry-run` / `fh-code compact --keep-last 12`（原子更新 `transcript.json`，保留所有 `call_id`/`tool_use_id` 配对与推理块；Freehand 写入不使用协作文件锁，请在当前会话自身的 `bash` 轮次内或会话空闲时执行） |
| 大小难预测、内容不敏感 | 在会话内 `fh-code auto --fold -- file1 file2 file3`，或设 `FH_CODE_AUTO_FOLD=1` 配合 `FH_CODE_MAX_BYTES`（512–65536）自动折叠（无 `--fold` 时若触发 `FH_CODE_AUTO_FOLD=1` 仍会写入快照） |
| 统计真实会话 `fh-code` 效果 | `fh-code eval sessions [--all|--limit 20] [--json]`（仅读元数据与命令/事件计数，不读对话原文或 `auth.json`）；设 `FH_CODE_STATS=1` 可自动记录纯数字指标 |
| 只需要知道测试是否成功 | `fh-code check -- npm test`，成功只返回 OK |
| MCP 有大量工具 | `fh-code discover SERVER 关键词` 看简介，`fh-code describe SERVER TOOL` 看完整定义 |
| 需要跨调用查回未显示的数据 | `fh-code unfold ID` 分页，或脚本内 `await unfold(args[0])` |

```sh
fh-code --fold auto - README.md package.json <<'JS'
return gather(args, async path => fh.head(await fh.read(path), 5))
JS
```

`gather` 最多并发三个独立读取，结果顺序与输入一致。一定检查 `errors`。折叠后 `folded.errorCount` 非零但错误表不全时，先取回再判断。`fh-code budget` 查看依据；当窗口未知时回退到 4096 字节，最紧时降到 512。它只影响启用折叠的返回值，不修改对话或模型上下文窗口。

**安全边界：** 这是受信任的本机 JS，拥有当前用户权限，不是沙箱。不要运行外部返回的代码，不要用来规避确认步骤。折叠原文以明文保存在当前会话 `.state/fh-code-folds`，文件权限 0600。引用一小时后失效；文件在下次保存或访问过期项时才清理。不要折叠密钥和敏感日志。快照并非当前工作树。

## 记住经验，不自动记住隐私

- `fh-code lessons [关键词]` 读取项目的 `LESSONS.md`。写简短的、经过验证的经验，手动审阅。不会把笔记当成命令执行。
- `fh-code checkpoint save` 从标准输入写入本地 Git 工作树的私有检查点。不会提交、改分支或自动继续任务。再次运行 `fh-code checkpoint` 查看，`recheck:true` 表示必须重新检查当前文件。`fh-code checkpoint clear` 清除。
- `fh-code stats on` 在当前 Freehand 会话开启数字统计；`fh-code stats --today` 看本地当天的 CLI 汇总和单列的会话累计模型数据。`fh-code stats off` 停止并删除数字记录。默认关闭，不上传。

```sh
fh-code checkpoint save <<'JSON'
{"done":"已接通任务去重","verified":"示例返回 3 个唯一失败任务","next":"检查缺失文件时的提示"}
JSON
```

## 真正比较模型或多人协作

```sh
fh-code eval plan skill bugfix refactor > study.json
fh-code eval plan workers bugfix refactor > workers.json
# 按协议补入独立的已完成会话目录、验收结果及端到端时间，再运行：
fh-code eval score study.json
```

这些命令只生成计划、读取结果，不会自行调用模型或启动 Agent。计费未知时输出 `null`。看[实验协议](docs/studies.md)了解配对、失败计费和双人收益的定义。

## 逐轮自动选路：Hybrid

在本机 Rex 新终端中，进入受信任的项目目录。只需首次用 `fh-code nexus setup` 设置新密钥，启动 `fh-code hybrid`（默认 Astra）或 `fh-code hybrid --lead opus`（Opus 5.6，需要已有的 Anthropic 授权）。它不是原生 `freehand` 命令的全局修改。普通 `freehand` 仍然照原样工作。

- `fh-code route -- '给日期函数补单元测试'`：终端离线预览，不需要密钥。进入 Hybrid 后用 `/route 任务` 预览。
- 每输入一行任务，先按公开可查的本地规则选择一路；助手固定为 `deepseek-v4p1-flash-1214`，不发 `auto`。翻译、排版、简单测试通常走 1214；架构、安全、审查、复杂或不明确的任务优先主模型。明显的简短追问沿用上轮；高影响任务优先主模型。可加 `@lead` 或 `@1214` 手动指定。规则不是安全边界，不要输入密钥。
- 每轮只启动一个前台 Freehand `-p` 进程，可能含多次模型和工具调用，按实际用量计费。无自动补发、切换或后台代理。`/exit` 退出。不同于 Rex 独立 Worker，两路直接使用当前工作树，**历史分开**；需要另一模型审查时，请直接说明要看哪些文件或差异。不会自动复制另一边的聊天，但 Freehand 仍可能读取工作区文件和项目指令。
- 为保持两路独立，每次启动 Hybrid 都新建路由上下文。上次会话的 ID 会显示在终端。此模式不等于 Freehand 原生交互 UI，只支持逐行任务。非交互式运行时的权限和工具行为以 Freehand 为准。

具体实验和局限见[路由与测速说明](docs/hybrid.md)。

## 可选：Astra / Opus 主会话 + 单个 DeepSeek 1214 助手

在 Mac 本机 Rex 的**新终端**里执行 `fh-code nexus setup`。只在 macOS 隐藏输入提示里粘贴新建的 Nexus Key，不要粘贴到聊天、命令行参数或代码中。`fh-code nexus status` 仅检查钥匙串条目，不会测试额度。已泄露的旧 Key 请先撤销。

照常在项目目录启动 `freehand`，主模型由原有 Freehand 配置决定。需要委派时明确说「这次只让 DeepSeek 1214 在独立工作区给这个模块补测试，你负责审查，不要自动合并」。这个助手需要本机 Rex、已有提交的 Git 仓库和可重复的验收命令；仅限受信任的项目。`deepseek({task,files,check})` 只派一个助手，使用 Fireworks Chat Completions 固定模型 `deepseek-v4p1-flash-1214`，没有 Auto 或降级路由。授权前请确认任务和助手将读取的代码允许交给 Fireworks 处理。会消耗 Nexus 额度，也可能有主模型费用。

助手从已提交的 HEAD 建独立工作区，会在自己的分支提交改动。任务文字和文件范围会用于本机编排，切勿放入密钥。助手不会自动收到主会话或未提交编辑。主模型需要复核回执、差异和测试；失败或超时时先查看 Rex 状态，不要重复派发。文件限制通过完成后的 Git 差异检查执行，并非沙箱。
