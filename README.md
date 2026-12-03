# dsh-talent-tree · 学习天赋树

[![npm](https://img.shields.io/npm/v/dsh-talent-tree)](https://www.npmjs.com/package/dsh-talent-tree) ![license](https://img.shields.io/badge/license-MIT-blue)

DeepSeek Harness 插件：说一句"我想学会拉格朗日中值定理"，AI 把它拆成一张前置知识图，像游戏里的天赋树一样显示出来。你通过讲解或小测证明自己会了，对应节点才会点亮（铜 / 银 / 金）。

> **English** — A DeepSeek Harness plugin that turns any learning goal into a game-like talent tree of prerequisite knowledge points. Each point lights up (bronze / silver / gold) only after you prove you understand it; every point comes with a "hook" (the most intriguing formula, idea or question about it), a plain-language summary and a symbol glossary. All goals share one knowledge map, so a point you already know is reused (and stays lit) in every new tree; near-duplicates are flagged and can be merged. Includes a left-sidebar overview with a whole-map view, a pannable / zoomable tree with learning routes, recommendations, light-up animations, skip-ahead challenges and PNG export.

![左侧栏：所有学习目标和完整天赋树](docs/left-panel.png)

| 学习路线和钩子 | 点亮动画 | 公式与符号说明 |
|---|---|---|
| ![](docs/route.png) | ![](docs/light-up.png) | ![](docs/detail-card.png) |

## 安装

需要 DeepSeek Harness 0.2.1 及以上、0.3.0 以下（桌面版、网页版都可以）。在 DSH 里新开一个对话，发送下面任意一种：

- **从 npm 安装（推荐）**
  > 用 plugin_manager 的 install_bundle 安装 dsh-talent-tree
- **从 GitHub 安装**
  > 用 plugin_manager 的 install_bundle 安装 github:a961282799-crypto/dsh-talent-tree
- **从本地文件夹安装**（自己改代码时用，路径必须是从盘符开始的完整路径）
  > 用 plugin_manager 的 install_bundle 安装 C:\路径\到\dsh-talent-tree

安装时 DSH 会自动重启后台。左侧栏出现「天赋树」、右侧边栏引导页出现「学习天赋树」就是装好了；没出现的话，完全退出桌面版再打开。

命令行用户也可以：`dsh plugin --profile <profile> add dsh-talent-tree`。

**从旧名升级**（`dsh-plugin-techtree` / `dsh-skilltree`）：先让 AI 用 plugin_manager 的 remove_bundle 卸掉旧包，再安装 `dsh-talent-tree`。学习进度存在 `~/.dsh/techtree/knowledge.json`，路径没变，不会丢；工具名（`techtree_plan` 等）也没变，旧对话里的树照常显示。

本插件没有第三方依赖。使用命令行运行 Harness 时，需要 Node.js 22.13 或更新版本。

## 怎么用

**左侧栏「天赋树」**（和「插件」「自动化任务」在一起）：打开后左边是所有学习目标，右边是选中目标的完整天赋树。后台数据每 15 秒和切回窗口时自动刷新，离线时显示最近一次同步的结果。在顶部输入学习目标并点「生成」，会新建对话并填好提示词。学习过程中，AI 会保存当前知识点和正在等待回答的问题。点「继续学习」可打开原对话。没有学习记录的目标会创建一份新草稿。

**知识地图**：有两个以上目标时，左侧栏目标列表顶上会出现「知识地图」，把所有目标画在一张图上，被几个目标共用的知识点标 🔗。每个目标前面还有一张迷你天赋树缩略图，一眼看出学到哪了。

**对话里的右侧边栏**：在对话中，输入框下方会出现进度小徽章，点一下打开当前对话的天赋树；也可以在右侧边栏引导页点「学习天赋树」。这里的按钮直接把提示词发进当前对话。

**每个知识点的「钩子」**：AI 生成天赋树时，会给每个知识点配一句最能勾起兴趣的公式、想法或问题，比如「平均速度 60km/h，一定有某一刻速度表正好指着 60」。鼠标悬停在节点上就会冒出来，详情卡片顶部也会显示，开始学一个点时 AI 会先抛出它。旧的天赋树没有钩子的话，AI 下次查看时会自动补上。

**说明写得能看懂**：每个知识点的说明只用你在这一层已经学过的东西，用白话或小例子讲它是什么；提到后面的用途时也用白话，不搬后面才出现的符号。说明、名称、钩子里出现的每个符号，详情卡片的「符号说明」里都有一句白话解释（悬停气泡里也会带上），比如「$d_k$：每个向量里有多少个数（维度），常见是 64」。旧数据里看不懂的说明，AI 下次查看时会按这个标准重写。

**公式排版**：知识点名称、说明和钩子里的公式由 AI 写成 LaTeX（放在 `$…$` 里），用和聊天区同一套 KaTeX 排版，分式、根号、上下标都正常显示；拿不到 KaTeX 时插件自带一个简易排版器兜底。旧数据里直接写的 `1/√d_k`、`x^2` 也会自动美化，AI 下次查看时会把它们改写成 LaTeX。导出图片时公式转成 Unicode（如 1/√dₖ）。

**学习路线与推荐**：

- 绿色「推荐」标签标出现在最该学的那个点；打开天赋树时如果整棵树太小看不清，镜头会自动对准它。右上角 ◎ 按钮随时跳回推荐点。
- 点一个还没解锁的节点，路线上要学的点会标上 ①②③，详情卡片里列出完整路线。「按路线学」让 AI 按这个顺序带你学；「跳级挑战」让 AI 出综合题，答对就直接点亮它和你已经会的前置。
- 点详情卡片里的前置、解锁或路线，镜头会平滑飞过去。

**今日待复习**：顶部会出现「今日待复习 N」（输入框下的进度徽章、左侧栏目标列表上也有小标记），包括太久没复习的点和答题暴露漏洞、需要加固的点。点一下，AI 就在对话里把它们一个个考一遍：答得好刷新复习时间，答得不好降一级或标记需加固并当场补上。

**今日学习**在左侧主面板显示一份短任务，最多包含两个待复习点和一个可学的新点。点「开始」生成这次学习的对话草稿。

**详情卡片**：拖动顶部的小横条，往下拉关闭、往上拉展开；点画布空白处也能关闭。已点亮的点会显示「点亮依据」，被别的目标共用的点会列出「也出现在」哪些目标。在左侧主面板可以点「编辑前置」增删依赖，保存前会显示受影响的目标，后续 AI 规划会保留手动修改。点「合并知识点」可选择要保留的点并确认。AI 建议的合并也可以从左侧的「查看建议合并」打开。可以撤销最近一次合并，受影响的节点有后续修改时会保留这些修改并提示冲突。

**不同类型，不同外形**（画布左上角「图例」按钮点开）：

| 类型 | 卡片 | 图标 |
|---|---|---|
| 概念 | 圆角 | 圆形 |
| 定理 | 方角、粗边框 | 方形 |
| 方法 | 左侧一道粗边 | 菱形 |
| 证明思路 | 对角圆角（叶子形） | 叶子形 |
| 技能 | 胶囊形 | 盾形 |
| 目标 | 放大一圈，金色「目标」角标 | 旗帜 |

**点亮的时候**：节点弹一下、炸出一圈光点，连出去的线依次亮起，顶部提示「点亮 X」「解锁了 N 个新知识点」，镜头自动移过去。

**导出图片**：右上角 ⤓ 按钮把整棵树（含钩子）存成 PNG，同时复制到剪贴板。

**操作天赋树**：

- 按住拖动（空白处或节点上都行）平移，拖动时不会选中文字；鼠标滚轮缩放（Windows 开了显示缩放也一样），触控板双指滑动平移、捏合缩放。
- 右上角「－ / ＋ / 适应窗口」按钮；双击空白处复位；画布获得焦点后也能用方向键、`+` `-` `0`。

### 教学质量

- AI 一次只问一个问题；检验题要你自己讲、算或举例，不能只回答"懂了"。卡住时先给提示，不直接给答案。
- 你发的练习题或资料，AI 会一步步带你做，而不是直接给出完整解答。
- 插件端硬性把关：每个点一次最多升一级，同一个点一分钟内不能连升两次，一分钟内最多点亮 6 个点；超出的调用会被拒绝并告诉 AI 原因。

### 节点状态

| 外观 | 含义 |
|---|---|
| 锁形图标，半透明 | 前置知识还没点亮 |
| 蓝色虚线框，图标轻微呼吸；连到它的线在流动 | 前置全部点亮，现在就能学 |
| 铜 / 银 / 金色奖章发光（金色带扫光） | 了解 / 理解（能说出为什么）/ 会用（能解新题） |
| 橙色边框 + 橙色小圆点 | 答题暴露了漏洞，需要加固 |
| 发光变暗 + "该复习了" | 太久没复习（铜 3 天、银 7 天、金 21 天） |

### 跨对话的个人知识地图

所有节点和掌握程度存在 `~/.dsh/techtree/knowledge.json`（设置了 `DSH_HOME` 时在 `$DSH_HOME/techtree/`）。**同一个知识只学一遍**：AI 规划前会读取地图摘要并复用已有的知识点 ID。名称相近的点会提示确认，`C++` 和 `C#` 会保留为各自的节点。多实例共享同一个文件时，写入会排队。最近一份有效的旧版本保存在 `knowledge.json.bak`，主文件无法读取时会尝试加载它。

换存储位置：在 profile 的 `cordis.patch.yml` 里覆盖这一行（桌面版的文件在 `~/.dsh/profiles/desktop/cordis.patch.yml`，设置了 `DSH_HOME` 时在 `$DSH_HOME/profiles/desktop/`）：

```yaml
- insert:
    - id: techtree
      name: dsh-talent-tree
      config:
        dataFile: /绝对路径/knowledge.json
```

## 结构

| 文件 | 作用 |
|---|---|
| `index.js` | Host 端：教学工具和提示词、`techtree` 会话投影、左侧栏用的 `GET / POST /api/techtree/library`（走宿主登录校验） |
| `store.js` | 知识地图读写、跨进程写入锁、备份与恢复 |
| `graph.js` | 纯逻辑：校验、按 id/名称去重合并、相似名称检测、合并重复知识点、环检测、前置闭包、节点状态、知识地图摘要 |
| `client.js` | 界面：左侧栏「天赋树」入口和主面板（目标缩略图、知识地图）、右侧边栏页面、可拖动缩放的节点图（路线、推荐、钩子气泡、点亮动画、可拖动的详情卡片、导出 PNG）、composer 下方的进度徽章 |
| `test/` | `npm test`（Node 22.13+），覆盖图逻辑、并发写入、工具→投影数据流、界面渲染 |
| `docs/` | README 用的截图（不随 npm 包发布） |

### 模型能用的工具

- `techtree_plan(goal_id, nodes[])`：生成或扩展天赋树，每个节点带 `hook`（钩子）。依赖不存在或成环时会报错让模型重来。
- `techtree_record(node_id, level 0-3, weak?, evidence)`：记录掌握程度，必须写明证据（详情卡片里显示为「点亮依据」）。一次最多升一级。
- `techtree_view(goal_id?, map?)`：读取当前进度，带上 `goal_id` 可以把旧目标拉进当前对话；`map=true` 时附上整张知识地图的摘要，供规划时复用已有知识点。
- `techtree_merge(from_id, into_id, reason)`：建议合并两个等价点，在左侧面板确认后应用。
- `techtree_checkpoint(node_id, question)`：保存学习进度和下一道待回答的问题，供「继续学习」打开原对话。

### 数据流

每次工具调用都把当前对话的完整天赋树快照写进工具结果的 `meta`，`techtree` 会话投影折叠这些结果并推给前端。所以侧边栏和对话记录永远一致，恢复、分叉对话也不会错乱。全局 `knowledge.json` 只负责跨对话共享掌握程度。

### 对模型上下文的影响

- 系统提示词增加一段固定的教学规则（约 1,600 token），内容不变，不影响 KV 缓存复用。
- 教学工具的 schema。
- 知识地图摘要只在 AI 调用 `techtree_view(map=true)` 时出现在工具结果里。
- 天赋树内容只出现在工具结果里，不进系统提示词。

## 已知限制

- 侧边栏不会在生成天赋树后自动弹出，需要点进度徽章或从引导页打开。
- 从左侧栏生成新目标或开始今日学习时，会新建对话并填好提示词，需要自己按发送。
- 在另一个对话里点亮的节点，要等当前对话下一次调用 techtree 工具（或点「刷新」）才会更新。
- 界面文字只有中文和英文；其他语言显示英文。
