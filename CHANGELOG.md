# Changelog

## 1.2.0

### English

- Add the **Review** section next to **All** and **Likes** with three ways to revisit past thoughts across your vault: **On this day**, **Calendar**, and **Random**.
- **On this day** groups thoughts written on today’s local calendar date in past years (with real leap-day matching, relative year headings, and 50-item pagination).
- **Calendar** shows a Monday-first monthly calendar with dot indicators for days that have thoughts, keyboard navigation, a Today shortcut, and a per-day timeline beneath the grid.
- **Random** surfaces one thought uniformly at random from all thoughts written before today, with an **Another thought** action that never repeats back-to-back when at least two exist.
- Turn the direct quote count next to the quote arrow into a dedicated button that opens the read-only **Follow-ups** modal listing all thoughts that directly quote the original record in chronological order, with pagination, live sync updates, and safe source-file opening.

### 简体中文

- 在「全部 / 喜欢」旁新增「回顾」入口，提供 **历史上的今天**、**日历** 与 **随机漫游** 三种面向全库有效记录的回顾方式，切换时自动保留草稿、引用目标及上次浏览位置。
- **历史上的今天**按本地时区归日展示往年同一天的全部记录（严格匹配真实闰日、显示距今年数并支持 50 条分页）。
- **日历**提供周一为首列的月历视图、有记录日期的小点标记、完整键盘导航、「今天」快捷返回以及选中日的独立时间线。
- **随机漫游**从今天以前的全部往日记录中等概率抽取一条展示，支持随时「换一条」（至少两条时不连续重复）。
- 将引用箭头旁的直接引用次数升级为独立按钮，点击可打开只读 **后续记录** 弹窗，按时间正序查看直接引用原记录的所有后续想法，支持分页、实时同步更新与校验后在新标签页打开源文件。

## 1.1.0

### English

- Add **All / Likes** navigation below the composer and an inline action bar beneath each thought with a heart button to like or unlike thoughts without modifying their Markdown files or timestamps.
- Add an inline quote button beneath each thought showing the direct quote count across the vault (hidden when zero or while verifying), and remove the duplicate Quote entry from the More menu.
- Add the **Quick capture** command (`quick-capture`) to jot down a thought in a lightweight modal without leaving your active note, changing its selection, or opening the timeline.
- Add shared local draft persistence (including quote target and safe recovery/verification for interrupted publishes) across both the timeline composer and Quick capture modal.
- Add `[[` note wikilink autocomplete in both composers, ranking by basename prefix, basename substring, path substring, and recency, with disambiguated folder paths for duplicate note names.

### 简体中文

- 在输入卡片下方新增「全部 / 喜欢」导航，并在每条记录正文下方常显爱心与引用操作栏；点赞与取消点赞保存在插件数据中，不修改原 Markdown 文件内容或修改时间。
- 记录下方的引用箭头支持一键进入引用输入态，并在有直接引用时显示全库直接引用次数（零次或统计未完成时隐藏），同时移除「更多」菜单中重复的引用入口。
- 新增 **快速记录** 命令（`quick-capture`），无需切换当前笔记、不改变选区、也不必先打开时间线即可随时记下一条想法。
- 新增本机单仓库共享草稿自动保存与恢复（包含引用目标，并支持中断发布后的安全核对与恢复），时间线与快速记录弹窗实时共享同一份草稿。
- 在时间线输入框与快速记录弹窗新增 `[[` 笔记双链补全，按文件名开头、文件名包含、路径包含及最近修改排序，自动区分同名笔记目录。

## 0.2.7

### English

- Update composer auto-resize to use Obsidian's `setCssProps` with a CSS custom property instead of direct `.style.height` assignment to satisfy Obsidian plugin review guidelines.

### 简体中文

- 将输入框自动增高逻辑改为通过 Obsidian 的 `setCssProps` 配合 CSS 自定义变量实现，移除直接赋值 `.style.height`，以符合 Obsidian 社区插件审核规范。

## 0.2.6

### English

- Redesign the Murmline view with a unified top header containing the brand title and inline search box (wrapping cleanly on narrow screens).
- Refine the thought composer into a borderless-footer card with auto-resizing input, no native resize handle, and a softer disabled state for the Post button when empty.
- Upgrade the timeline to a date-grouped vertical rail layout with tabular timestamps, day-scoped connector lines, tinted quote cards, and calmer row hover actions.

### 简体中文

- 重新设计 Murmline 顶部栏，将品牌标题与搜索框合并为单行排布（窄屏下自动换行适配）。
- 优化想法输入区为一体化卡片，移除原生拖拽缩放角标与内部分隔线，支持随内容自动增高，并在空输入时柔和置灰「发布」按钮。
- 升级时间线为按日期分组的竖向时间轴布局，采用等宽时间戳、按日精准起止的时间轴连线、柔和底色引用块以及更克制的行末操作按钮。

## 0.2.5

### English

- Add `#tag` autocomplete in both the thought composer and search box, ranked by prefix match, usage count, and recency, with keyboard navigation (`ArrowUp`/`ArrowDown`, `Enter`/`Tab`, `Escape`), IME safety, and lazy tag indexing across the `Murmline/` folder.
- Render clickable `http(s)://` URLs (trimming trailing sentence punctuation and unbalanced outer brackets) and `[[wikilink]]` / `[[wikilink|alias]]` internal links inside timeline entries while preserving text selection and keeping `#` inside links out of tag matching.
- Validate `[[wikilink]]` targets before opening in a new tab and show a notice when a linked note does not exist instead of creating an empty file.

### 简体中文

- 在想法输入框与搜索框新增 `#标签` 自动补全，按前缀优先、使用频次与最近使用时间排序，支持键盘导航（上下方向键、`Enter`/`Tab`、`Escape`）、输入法组合态兼容及 `Murmline/` 文件夹的惰性标签索引。
- 正文支持识别可点击的 `http(s)://` 外部链接（自动裁剪句末标点与不平衡外层括号）及 `[[双链]]` / `[[双链|别名]]` 内部链接，保留拖选复制且避免链接内 `#` 误识别为标签。
- 点击 `[[双链]]` 前先校验目标笔记是否存在，存在时在新标签页打开，不存在时弹出提示而不创建空白文件。

## 0.2.4

### English

- Lock quote selection and cancel-quote controls while publishing is in progress so in-flight posts cannot lose retry idempotency or discard newly selected quotes.
- Clear transient sync/flush errors automatically once subsequent vault updates succeed, and track pagination by search session so switching into or out of search never leaves stale loading states or hides/shows the load-earlier button incorrectly.
- Clear stale failed-read counts in search when a previously unreadable file is updated, dismiss the delete confirmation modal consistently when a file becomes invalid before trashing, and allow keyboard activation on `#tags` and quote cards even with an active text selection.
- Refine filename collision detection with `vault.adapter.exists` case-sensitivity checks so unindexed writes keep their attempted path while OS-level case/normalization collisions cleanly advance to a numbered suffix without redundant probes.

### 简体中文

- 发布进行中锁定「引用」与「取消引用」操作，避免请求未返回时破坏重试防重机制或覆盖新选中的引用目标。
- 目录同步/刷新错误在后续 Vault 更新恢复后自动清除；分页状态按搜索会话隔离，避免在翻页途中进入或退出搜索时残留加载态或误显「加载更早记录」按钮。
- 搜索态下此前读取失败的文件被修改重新入队后及时清除过期错误计数；删除前最终预检遇到无效记录文件时与刷新流程一致自动关闭弹窗；支持在已有文本选区时通过键盘正常激活 `#标签` 和引用卡片。
- 改进发布时的文件名冲突判定，结合 `vault.adapter.exists` 大小写敏感检测，确保已落盘但尚未入索引的写入保留原目标路径，同时对系统级大小写/规范化冲突顺延序号且不重复探测。

## 0.2.3

### English

- Fix the quote preview bar layout so the timestamp and preview text stack vertically and wrap cleanly on narrow screens.
- Fix same-day filename collisions that differ only in letter case on macOS, Windows, and iOS, and cap filename slug byte length for emoji-heavy posts.
- Allow selecting and copying timeline text and `#tags` directly, recognize tags after `(` and CJK quotation marks, and toggle `#tags` case-insensitively.
- Fix search loading and retry edge cases, refresh quote card timestamps across midnight or timezone changes, clear stale frontmatter/IME states, and avoid highlight timer races.

### 简体中文

- 修复引用预览条布局，使时间与预览正文垂直排布并在窄屏下正常换行。
- 修复 macOS、Windows 和 iOS 上同日仅大小写不同的文件名冲突导致发布失败的问题，并限制多字节表情摘要的文件名字节长度。
- 修复时间线正文、引用卡片和 `#标签` 无法直接拖选复制的问题；支持在英文括号 `(` 和中文引号/书名号后识别 `#标签`，并忽略大小写切换标签筛选。
- 修复搜索加载中误显「加载更早记录」及分页重试回退的问题，修复跨午夜/切换时区后引用卡片时间不刷新、无效 YAML / 移出目录后的时间戳缓存残留、输入法组合态卡死与高亮定时器竞争问题。

## 0.2.2

### English

- New posts use a local date and text excerpt such as `2026.11.20_你好.md`. Same-day duplicates receive a numbered suffix. Existing notes and quotes remain readable.
- Show only the placeholder in each empty input and keep long quote previews from overlapping the next thought.

### 简体中文

- 新记录按本地日期和正文摘要命名，例如 `2026.11.20_你好.md`。同日同名的记录自动添加序号，旧笔记及其引用仍可读取。
- 正文框和搜索框为空时只显示框内提示，较长的引用预览也能完整换行，避免与下一条想法重叠。

## 0.2.1

### English

- Name new posts after an excerpt of their own text, so a note's title reads like the thought instead of a random timestamp and UUID. The timestamp prefix keeps the timeline order and older files keep working unchanged.
- Remove the hover tooltips that appeared over the composer and the search field.

### 简体中文

- 新发布的记录以正文摘要作为文件名，笔记标题直接显示想法内容，不再是随机的时间戳与 UUID。保留时间戳前缀以维持时间线顺序，旧文件无需改动仍可正常读取。
- 去掉输入框与搜索框上方的悬停浮层提示。

## 0.2.0

### English

- Quote an earlier thought from its **More (⋯)** menu to write a new follow-up. The original stays untouched, and the reply shows a single-level quote card beneath its text.
- Copy a thought's text, copy a note link that follows your Obsidian link format, or open its source file in a new tab — all from the **More (⋯)** menu.
- Search the whole `Murmline/` folder by keyword, or click a `#tag` in any thought to filter. Results keep the timeline layout and load 50 at a time.
- Tags such as `#reading/notes` are clickable, and filtering by `#reading` also finds `#reading/notes`.
- Quote cards and searches survive edits, moves, and multi-device sync, with clear messages when a quoted thought is missing or unreadable.

### 简体中文

- 在任意想法的 **更多（⋯）** 菜单里选择「引用」，即可针对它写一条新想法。原记录保持不变，新想法正文下方会显示单层引用卡片。
- 在同一条 **更多（⋯）** 菜单里，可以复制正文、复制遵循 Obsidian 链接格式偏好的笔记链接，或在新标签页打开源文件。
- 支持按关键词实时搜索整个 `Murmline/` 文件夹，也可点击正文中的 `#标签` 进行筛选。结果沿用时间线样式，每次加载 50 条。
- `#读书/摘录` 这类标签可直接点击，按 `#读书` 筛选时也会同时命中 `#读书/摘录`。
- 引用卡片与搜索结果会在编辑、移动和多端同步后自动更新；被引用想法缺失或读取失败时会明确提示。

## 0.1.0

### English

- Republished the plugin as **Murmline** with the plugin ID `murmline`.
- Capture thoughts of up to 140 characters from the ribbon or command palette. Combined emoji count as one character. Post as often as you like, including offline.
- Browse a private timeline grouped by local date. Load earlier thoughts in pages of 50 and delete an individual thought after reviewing its text.
- Keep each thought as a Markdown file in your vault. Posts remain readable after you disable Murmline.
- Use Murmline in English or Simplified Chinese on Obsidian 1.8.7 or later.

### 简体中文

- 插件更名为 **Murmline**，以新插件 ID `murmline` 重新发布。

- 从侧栏或命令面板记录想法，每条最多 140 字，组合表情计为一个字。支持离线发布，条数不限。
- 按本地日期回看私人时间线，每次最多加载 50 条更早的记录。核对正文后可单独删除一条想法。
- 每条想法独立保存为仓库内的 Markdown 文件，停用插件后仍可阅读。
- 支持 Obsidian 1.8.7 及以上版本，界面跟随宿主显示英文或简体中文。
