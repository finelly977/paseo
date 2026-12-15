# Design

Tokens — every color, font size, weight, spacing step, radius, icon size — live in `packages/app/src/styles/theme.ts`.

---

## 1. Character

Paseo is minimal, spacious, quiet, confident. Whitespace is deliberate. Nothing crowds, nothing decorates, nothing apologizes. A row, a label, a control. That is the bar.

The app is calm so the user's work is not. Every visual decision serves either _act on this_ or _understand this_ — never _look at this_.

Consistency comes from component reuse, not from hand-matching styles across surfaces. A row in the projects list, a row in settings, and a row in a modal are the same component, not three implementations that happen to look alike. When two surfaces do the same semantic thing in two different ways, one of them is wrong.

---

## 2. Component reuse

A semantic element used in three or more places is a primitive. One of a kind is a screen.

Primitives live in `packages/app/src/components/ui/` and `packages/app/src/components/headers/`. Card and row layout live in `packages/app/src/styles/settings.ts`. Section structure lives in `packages/app/src/screens/settings/settings-section.tsx`.

A pressable styled to look like a button is wrong; the button is `<Button>` (`packages/app/src/components/ui/button.tsx`). A bare `<Text>` styled to look like a section header is wrong; the section header is `<SettingsSection>` (`packages/app/src/screens/settings/settings-section.tsx`). A custom `Modal` for a confirmation is wrong; the confirmation is `confirmDialog` (`packages/app/src/utils/confirm-dialog.ts`). A hand-rolled overflow menu is wrong; the menu is `<DropdownMenu>` (`packages/app/src/components/ui/dropdown-menu.tsx`). A hand-rolled status pill is wrong; the pill is `<StatusBadge>` (`packages/app/src/components/ui/status-badge.tsx`).

Before adding a new component, read `components/ui/`. The primitive usually exists.

---

## 3. Hierarchy

浅色主题使用白色正文画布、灰白侧栏与浅灰输入面，文字以深中性色分级，默认字号下普通与辅助文字保持至少 4.5:1 对比。蓝色统一用于链接、主要操作和 Git 定位，绿色仅用于成功状态；Git 远端与标签使用柔和底色和深色文字。浅色与深色分别持有语义色，不以整行透明度表示未选中会话。

界面普通文字统一使用“外观 → 界面字号”，默认 16 像素。标题、正文、菜单、设置、Git 面板、按钮、时间戳和回合耗时保持相同字号；工作区侧栏列表使用 `fontSize.sidebar`，比正文小 1 像素，默认 15 像素，目录、会话、主机辅助标签、置顶与状态分组及“显示更多”一同缩放。网页通过工作区列表根节点的 `data-psidebar` 设置局部字号变量，不影响导航、正文或通过 Portal 打开的菜单、设置弹窗；原生端使用相同的侧栏字号 token，不缩小触控区域。紧凑插件内容与问答卡片通过 `data-pcompact` 排除网页的统一字号强制覆盖，并按主题基础字号缩放出 14/13 像素层级；普通设置和菜单仍跟随统一字号。其余非代码字号 token 映射到同一个设置值，网页同时覆盖 React Native Web 与 Markdown 渲染器自带的局部字号；代码区域通过 `data-pmono` 排除，代码、差异和终端继续使用独立代码字号。 Git 图表行内分支胶囊与更改数量徽标属于紧凑标记，字号为界面字号的 75%（默认 12 像素），通过 `data-pcompact` 仅排除全局字号覆盖，仍使用界面字体；胶囊默认 18 像素高，数量徽标默认 16 像素高，多位数字自动加宽，不撑高列表行。

项目分组中的远程主机名平时在目录行最右侧右对齐，以辅助前景色显示一次，不再在每条会话下重复占用一行。同一项目跨多台远程主机时，标题汇总去重后的主机名。桌面空闲时不为隐藏的操作按钮预留宽度，也不固定主机名的百分比宽度上限；仅进入右侧操作区、键盘聚焦操作、菜单展开或移除进行中时，才按实际按钮宽度让位，移开后恢复完整可用空间。名称只有在当时可用宽度确实不足时才单行省略，目录行高度和操作区命中范围保持稳定；触控端继续常显操作。仅显示一台主机或桌面托管本机时沿用省略规则。没有目录父标题的独立置顶会话和状态分组保留“目录 · 主机”副标题，悬停预览继续提供具体会话的主机归属。

Markdown 标题保留半粗字重、段落间距和分隔线，字号与普通正文一致。用户消息气泡内边距为左右 12、上下 8 像素，回合之间的消息外间距由时间线统一负责。新用户回合在自己的行首持有两倍消息间距（默认 24 像素），不依赖上一条正文、耗时或折叠过程的下边距；首条消息不加空白，连续用户消息仍保持原有紧凑分组，历史与实时段衔接时一致。正文分隔线不能清除这段留白。命令输出、读取内容与代码面板在网页端由同一个视口处理横纵滚动，横向滚动条位于可视视口底部，无需先纵向滚到底；原生端保留手势滚动。

Weight has three tiers, applied by role:

- **Screen titles** — the title at the top of a screen — use `<ScreenTitle>` (`packages/app/src/components/headers/screen-title.tsx`), which renders `fontSize.base` at weight `400` on compact and `300` on desktop. Top-of-screen titles are lighter on desktop, not heavier. 二开宽屏工作区与新会话草稿由标签承载标题，顶部只保留导航与操作；紧凑布局继续显示标题。
- **Structural labels** use `fontWeight.medium`. This applies to section labels above a stack of rows (`packages/app/src/components/agent-list.tsx:519-523`, `packages/app/src/components/keyboard-shortcuts-dialog.tsx:63-67`), form field labels above an input inside a modal (`packages/app/src/components/add-host-modal.tsx:19-23`, `packages/app/src/components/pair-link-modal.tsx:24-28`), the title at the top of a modal/sheet/dialog (`packages/app/src/components/adaptive-modal-sheet.tsx:90-94`, `packages/app/src/components/ui/combobox.tsx:1607-1611`, `packages/app/src/components/welcome-screen.tsx:48-53`), action button labels in tight components such as the sidebar callout actions (`packages/app/src/components/sidebar-callout.tsx:218-221`), and inline data emphasis on dense metadata rows (`packages/app/src/components/git-diff-pane.tsx:2322-2327`, `packages/app/src/components/file-explorer-pane.tsx:1115-1122`).
- **Content** uses `fontWeight.normal`. This applies to settings rows (`packages/app/src/styles/settings.ts`), sidebar primary list-item titles (`packages/app/src/components/sidebar-workspace-list.tsx:2680-2686`, `packages/app/src/components/agent-list.tsx:572-578`), `<Button>` text (`packages/app/src/components/ui/button.tsx:80-84`), `<StatusBadge>` text (`packages/app/src/components/ui/status-badge.tsx:56-60`), and `<SidebarCallout>` titles (`packages/app/src/components/sidebar-callout.tsx:175-180`).

The rule, condensed: text that _names_ a surface or a group is `medium`. Text that lives _inside_ a surface or a group is `normal`. Top-of-screen titles are `<ScreenTitle>`, which is lighter still.

Foreground is for the thing being acted on: row titles, section headings, the selected sidebar item. `foregroundMuted` is for context: hints, descriptions, secondary metadata, placeholders, status text. 二开侧栏普通文字使用 `foregroundSidebar`，辅助文字沿用原有灰色。仅会话名称按选中状态区分：选中使用 `foregroundSidebar`，未选中以该色为基准向侧栏背景混合 6%，两者均不比工作区名称更亮；不通过整行透明度改变图标、状态、项目名称或选中背景，项目分组、状态分组与两种置顶保持一致。错误和警告保留语义颜色。

“外观 → 字体 → 文字亮度”按 70–150% 调整主前景色，100% 保留主题原配色；深色主题提高时趋向白色，浅色主题提高时趋向黑色。主前景的旧别名同步更新，辅助、强调和状态文字颜色不随之改变。每个主题保留未调整的 `baseForeground`，亮度始终从该基准计算；插件主题在构建时提供自己的基准。不得通过全页面透明度或滤镜实现，避免连带改变背景、图片与终端。

桌面与网页端可在“设置 → 外观 → 字体”填写本机已安装的字体名称；“界面字体”统一覆盖对话正文、回合耗时与时间戳、权限卡片、菜单及添加项目等弹窗，包括直接挂在文档 body 下的 Modal，不只覆盖主界面和共享浮层根节点；回合底部可见文字和用于占位的隐藏文字使用相同的界面字体与统一界面字号，悬停切换时间戳时不混用字体。“代码字体”独立作用于代码、差异和终端，权限卡片中的命令与代码内容仍按代码区域处理，留空恢复默认字体栈。原生 Android/iOS 目前不提供任意本机字体名称输入，不能照搬桌面设置。

- 思源黑体使用简体中文静态 Medium 文件时，Windows 传统字体族名称为 `Source Han Sans SC Medium`（中文名 `思源黑体 Medium`），可填写 `"Source Han Sans SC Medium", sans-serif`；完整字体族 `Source Han Sans SC` 的 Medium 对应字重 500，不能把填写完整族名当作已选择 Medium。当前设置没有独立字重选择器，变量字体也不通过名称指定字重。
- 霞鹜文楷等宽版填写 `"LXGW WenKai Mono", monospace`。先从 [Adobe 官方发布页](https://github.com/adobe-fonts/source-han-sans/releases) 或 [霞鹜文楷官方发布页](https://github.com/lxgw/LxgwWenKai/releases) 安装所需字体，字体名称输入框不会下载或安装字体；新安装字体若尚未被桌面外壳识别，再重开应用。
- 字体会改变字面、换行和段落密度，但不能消除主线程长任务。滚动性能对照应保持同一字体、字号、窗口和历史数据，不以字体替换掩盖布局抖动，也不通过降低滚轮速度或自定义滚动插值制造平滑感。

Mermaid 的内容尺寸以 SVG `viewBox` 为准，不能把首次测量容器的缩放边界缓存为图表尺寸。网页与移动端预览最高 480 像素，SVG 在预览内保持比例适配；网页缩放由外层视口统一负责，移动端放大查看允许图表按宽度展开并滚动。

Markdown 表格按整张表的可见内容估算各列需求，不均分列宽；短标签和数值列收窄，长说明列获取更多空间。表头和正文共用列宽，链接只计算可见文字，代码按可见内容计入；限制孤立超长地址对整列的影响。容器宽度及字号变化后重新分配；窄屏不足以保持可读列宽时仅表格横向滚动，不撑宽页面，不改变文本、代码、链接或复制内容。对话、文档预览和紧凑工具详情共用此规则。

Markdown 共享等值主题样式的编译结果，缓存按完整颜色、字体、字号和样式合并选项区分，并以 32 组为上限淘汰；不缓存渲染器实例、正文、链接回调或会话状态，主题和外观更新仍实时生效。披露组件保留期间复用正文元素，命令详情的正文工厂保持稳定，悬停、按压和开合状态变化不重新构建详情；关闭完成后仍卸载正文。网页的单条工具和思考详情只在主动开合时测量起止高度并启动一次高度、透明度动画，展开准备在同一次布局提交完成，不额外等待下一帧；结束后恢复自然高度。滚动重新挂载的已展开条目直接显示完整正文，流式输出与子命令尺寸变化不重播父层动画。网页和桌面当前回合结束时，只给正在追尾的可见过程行统一做 120 毫秒淡出，完成后一次性收起并对齐尾部；不逐行改变高度，不在旧会话打开、离屏或减少动态效果时补播。开启动画期间正文尺寸再次变化时，从当前可见高度续接剩余轨迹并保留原截止时间，不强制跳到完整高度，也不反复重启动画。虚拟行、常驻行和实时行共用稳定的 keyed 父列表，区域变化不卸载用户图片；虚拟器启用首帧沿用实际视口和滚动位置，补页变更索引时重新登记测量。

命令概览将两条回复（或可见边界、回合边界）之间连续的思考与工具调用统一合并为同一个过程折叠块（仅单条思考时不叠加冗余外框），并在桌面/网页端设 360 像素最大高度与独立滚动视口；子步骤采用克制的轻缩进与细竖线，当内容发生纵向溢出时在被遮盖的顶边或底边以柔和线性渐变透明遮罩自然淡出（未溢出时不施加遮罩），避免硬切截断；活跃过程块默认展开，下一条正文到达封口后自动收起，用户手动展开/收起偏好保留，移动端不自动弹出底部面板。过程块内的思考条目默认折叠为紧凑单行，展示真实思考耗时（≥ 1 秒且时间有效时）与首行预览，悬停提供低对比度底色。命令概览中的自动追尾只由首次打开或新增过程步骤触发，并以读者仍接近列表底部为前提（已展开时平滑滚动，减少动态效果时即时切换），不能在 `onContentSizeChange` 中无条件滚到末尾；读者主动上翻立即解除追尾，展开详情、动画结束和既有输出的尺寸修正不代表新的阅读意图，桌面内联概览与移动底部面板遵循同一规则。

历史过程展开后，说明文字与各段命令组进入普通对话流，不用一个内部滚动条包住整轮。命令组和单条详情保留各自展开层级。提供方在最终回复后补到的命令完成记录仍放回该回复之前，不能挂在回合尾部。耗时入口显示“用时”，左侧为 12 像素 Lucide Layers 叠层线框图标，与文字按行框居中、共用辅助前景色，普通历史与 Codex 原生历史保持一致；右侧保留独立展开箭头。单位使用 h、m、s 短写；中断回合同样显示用时，真实错误另行保留。命令行使用 12 像素正方形终端图标，图标槽不可被长文本挤窄；图标与标签按文字行框居中对齐，文字保持统一界面字号。纯图片工具结果的“已查看图像”入口默认收起，只有用户明确展开时才挂载缩略图。命令输出底部不再追加成功、运行中等状态行或预留高度；标题反馈与真实错误保留。当前模型为 GPT 时，显示投影隐藏历史和实时思考（包括思考工具），原始记录、回合耗时及其他模型的思考保持不变。

`foregroundExtraMuted` is reserved for passive chrome that must sit behind muted text, such as an always-visible window control. Use the solid token instead of lowering SVG opacity; per-path opacity makes overlapping icon strokes render unevenly. Interactive hover and pressed states return to `foreground`.

Accent is the one CTA per surface. A `<Button variant="default">` filled with `accent` appears at most once on a page. Most pages have zero — settings is mostly toggles and text, the workspace pane is mostly content, the chat composer is the input itself.

二开输入框发送与停止按钮统一为 24 像素圆形，并使用黑白配色：暗色主题白底黑图标，亮色主题黑底白图标；停止图标及回合末尾复制、分叉图标为 12 像素，完成耗时文字为 11 像素。图标缩小不缩减原有点击范围。

Destructive is a color, not a click. Restart-daemon and remove-host are `<Button variant="outline">` in the row trailing slot; the destructive surface only appears inside the `confirmDialog` (`packages/app/src/screens/settings/host-page.tsx:541-547`). Workspace archive opens a confirm dialog before any red appears (`packages/app/src/components/sidebar-workspace-list.tsx`). Red appears after the user has indicated intent.

---

## 4. Buttons

The button is `<Button>` (`packages/app/src/components/ui/button.tsx`). It has five variants. Each has one job.

`default` is the one primary action on a surface — filled with `accent`. At most one per page. The primary slot inside an `<AdaptiveModalSheet>` and the highlighted action on the welcome screen are the canonical uses.

`secondary` is the paired action when two actions carry equal weight — filled with `surface3`. The component default is `secondary`, which matches its frequency in the codebase.

`outline` is the low-frequency action that lives on a row — transparent with `borderAccent`. Restart, Remove, Update on host detail (`packages/app/src/screens/settings/host-page.tsx:585-594`).

`ghost` is structural and non-committal — no border, no fill. Back arrows, header toggles, "Load more" footers (`packages/app/src/screens/sessions-screen.tsx:54-63`), more-affordances. Ghost is used when the affordance is part of the chrome, not a decision.

`destructive` is filled with `destructive`. It only appears inside a confirm. The button on the page is `outline`; the destructive button is the confirm button inside the dialog.

Sizes: `xs` for ultra-tight inline triggers. `sm` for any button sitting in a row. `md` is the page default. `lg` is reserved for large standalone CTAs.

Sizes are a shared contract across control kinds, defined once in `control-geometry.ts`: `xs` = 28px tall with `fontSize.xs` labels, `sm` = 32px with `fontSize.sm`, `md`/`lg` = 44px with `fontSize.sm`. `<SegmentedControl>` (`packages/app/src/components/ui/segmented-control.tsx`) takes the same `xs`/`sm`/`md` sizes — a segmented control next to a `<Button>` of the same size always matches in height, label size, and horizontal padding. Thin chrome such as the file toolbar uses `xs`; settings rows use `sm`. Never shrink a control's font or padding locally to fit a context — if the context needs a smaller control, the size tier is missing or the wrong one is in use.

A `<Pressable>` wrapping a `<Text>` is a sixth variant. It is wrong. `<Button>` accepts `style`, `textStyle`, `leftIcon`, `disabled`, `size`, and `variant`.

---

## 5. Borders

Borders group, separate, or rarely emphasize.

A logical block of related rows lives inside a card — one border around the whole group. The card primitive is `settingsStyles.card`; the keyboard-shortcuts dialog uses the same shape inline (`packages/app/src/components/keyboard-shortcuts-dialog.tsx:68-73`). The border defines what belongs together.

Rows after the first inside a card carry `settingsStyles.rowBorder` — a single top border. The first row never has one. The same divider pattern appears in the keyboard-shortcuts dialog rows (`packages/app/src/components/keyboard-shortcuts-dialog.tsx:74-83`). Rows do not need their own background to feel separated.

A list that is itself the page content — sidebar items in `sidebar-workspace-list.tsx`, the workspace list, the agent list (`packages/app/src/components/agent-list.tsx`) — uses spacing and surface, not borders, to separate items. Rows-in-a-card is an interior pattern; lists-as-pages are not.

Pane chrome — the workspace pane header, the file-explorer header, the diff pane header — uses a single bottom border to separate the header from the content (`packages/app/src/components/git-diff-pane.tsx:2328-2331`). One border, no shadow.

`borderAccent` is reserved for the outline button. Inputs use `border`. Single-thing borders are wrong; a single bordered element is either a card with one row (use the card) or it does not need a border.

---

## 6. Pickers

Five primitives. The pick is determined by option count, the need to search, and how the picker is anchored.

`<DropdownMenu>` is for a small fixed set anchored to a trigger. Theme picker, kebab menus on workspace and project rows (`packages/app/src/components/sidebar-workspace-list.tsx:684-770`), row "more" menus. Items can be async (`status: "pending"`) and can include destructive entries. Under ~10 options where the user knows what they're looking for.

`<Combobox>` is for a large or searchable list. Host switcher in the sidebar footer, model selector in the composer, branch switcher in the workspace header (`packages/app/src/components/branch-switcher.tsx`). The user types to find the option, or the list is long enough to scroll.

`<ContextMenu>` is for right-click and long-press on a target. The row is the trigger; there is no visible affordance. Used for incidental actions on workspace rows in the sidebar (`packages/app/src/components/sidebar-workspace-list.tsx`).

`<AdaptiveModalSheet>` is for a focused task. Multi-field forms (`packages/app/src/components/add-host-modal.tsx`, `packages/app/src/components/pair-link-modal.tsx`, `packages/app/src/components/project-picker-modal.tsx`), confirmations with detail, anything that earns a backdrop. Bottom sheet on compact, centered card on desktop. Raw `Modal` is wrong for any of these.

`<AdaptiveModalSheet>` owns compact bottom safe-area padding inside the sheet so the sheet background still reaches the screen bottom. If a sheet's first snap point is shorter than its header, content, and safe-area clearance, raise that snap point rather than moving the sheet container.

`confirmDialog` is for destructive yes/no and imperative confirmation. Promise-based: `await confirmDialog({ destructive: true, ... })`. Anything where a wrong click loses work.

Three themes is `DropdownMenu`. Thirty hosts is `Combobox`. A label and a value is `AdaptiveModalSheet`. "Are you sure?" is `confirmDialog`.

---

## 7. Density and rhythm

Settings detail pages, the projects detail page, and any list+detail content sit inside a centered, max-width 720 column (`packages/app/src/screens/settings-screen.tsx`, `packages/app/src/screens/projects-screen.tsx`). Lines stay readable, the eye does not have to track wide horizontal distances. Form modals carry their own narrower content frame (`packages/app/src/components/add-host-modal.tsx`).

Workspace and chat surfaces use the full width — these are working surfaces, not reading surfaces. The composer carries `MAX_CONTENT_WIDTH` from `packages/app/src/constants/layout.ts` to keep lines readable while letting the workspace pane fill the rest.

Sections sit apart. `<SettingsSection>` owns its own bottom margin; the next thing is wrapped in another `<SettingsSection>`. The agent-list `sectionHeading` carries the same `marginTop`/`marginBottom` rhythm (`packages/app/src/components/agent-list.tsx:511-517`). Adding `marginBottom` to a section is wrong.

Cards inside a section sit closer than sections. Rows inside a card touch — only the divider separates them. The rhythm is page → spacious; section → spacious; card → tight.

Rows have generous vertical padding: roughly 16px of content plus 16px of vertical padding for settings rows, 8–12px for sidebar list items where many rows must fit. Compressing rows below the established density to fit more on the screen is wrong. Too many rows means more cards or more sections, not smaller rows.

The whitespace is the design.

---

## 8. Responsiveness

Compact-first. The small case is designed; the large case adds chrome around it.

分类与详情沿用同一组组件；设置页与 Projects 仅在桌面外框上有所不同：

- On compact: full-screen list with `<BackHeader>` at the top. Tapping a row pushes a full-screen detail with its own `<BackHeader>` that returns to the list.
- 桌面设置使用 `<AdaptiveModalSheet>` 的居中浮层，面积占浮层实际可见视口的 90%，宽、高按 `√0.9` 等比缩放（各约 94.87%），尺寸在共享浮层中最后应用以覆盖旧上限，分类侧栏为 240 像素，内容独立滚动；分类使用较深的 `surface0`，主体使用 `surfaceSidebar`，沿用 `<ScreenHeader>`、`<HeaderIconBadge>`、`<ScreenTitle>`，右上角提供关闭按钮。背景工作区包括已展开的 Explorer 保持可见，不重新获取路由焦点；关闭时保留阅读位置。Projects 继续使用原有的全屏 320 像素侧栏与详情布局。

The branching is one `useIsCompactFormFactor()` check at the top of the screen component. The list and the detail are the same components in both layouts; only the framing changes.

The workspace screen (`packages/app/src/screens/workspace/workspace-screen.tsx`) follows a different but parallel rule: tabs collapse on compact, panes split on desktop. The sidebar (`packages/app/src/components/left-sidebar.tsx`) is overlaid on compact and pinned on desktop.

窄桌面窗口依据实际工作面宽度决定是否显示应用侧栏：已展开的 Explorer 保留当前宽度及 400 像素中心目标宽度。设置浮层独立覆盖整个窗口，不再将其分类与详情宽度计入背景工作区的侧栏宽度预算。背景 Explorer 与专注模式继续参与工作区原有宽度计算，避免打开设置时改变后方布局。临时限制只影响渲染，放宽窗口后恢复用户保存的侧栏宽度，不另设紧凑断点。

Electron window controls are top-corner obstructions, not a compact-layout condition. Rendered surfaces declare which top corners they physically occupy; only those corners receive clearance. Full-window overlays redeclare both corners. A focused split pane owns both corners; if focus restoration temporarily exposes the full split tree, the split boundary reserves one top strip instead of assigning a control rectangle to an arbitrarily narrow leaf. The 720px desktop breakpoint preserves the default 320px sidebar and target 400px center width when the Explorer is closed; it is product policy, not an obstruction gate.

A new list+detail feature copies the settings shell. A new workspace-shaped feature copies the workspace shell. Inventing a third shape happens in design review, not in a PR.

---

## 9. Copy and voice

Sentence case. "Pair a device", "Danger zone", "Restart daemon", "Inject Paseo tools", "No sessions yet", "Load more". Proper nouns retain casing — Paseo, Beta, Stable, Local. Title case is wrong.

No trailing periods on row titles, labels, or buttons. No trailing period on a single-clause hint: "What happens when you press Enter while the agent is running" (`packages/app/src/screens/settings-screen.tsx:271-272`). Periods exist inside multi-sentence prose: "Restarts the daemon process. The app will reconnect automatically."

Empty-state strings are short noun phrases or short sentences: "No projects yet", "Select a project", "No sessions yet" (`packages/app/src/screens/sessions-screen.tsx:74-76`), "Host not found".

Buttons are imperative: Save, Cancel, Restart, Remove, Update, Install update, Add host, Load more. In-flight labels are present-participle with a literal three-dot ellipsis: "Saving...", "Restarting...", "Removing...", "Loading...".

Error copy is direct. "Unable to remove host" (`packages/app/src/screens/settings/host-page.tsx:697`), not "Sorry, we couldn't remove the host." Recovery instructions are concrete: "Wait for it to come online before restarting." Errors describe state; they do not editorialize.

Terminology:

- Workspace, never "checkout".
- Host, except where the user-facing concept is the daemon process itself ("Restart daemon").
- Project, not "repo" or "repository".
- Provider, not "model provider".
- Session and agent are distinct: a session is a historical entry in `sessions-screen.tsx`; an agent is a live entity in the workspace.

---

## 10. States

Loading is inline by default. `<LoadingSpinner size={14} color={foregroundMuted} />` sits next to the thing it relates to (`packages/app/src/screens/settings/providers-section.tsx:227-231`). Page-level loading is a centered `<LoadingSpinner size="large">` (`packages/app/src/screens/sessions-screen.tsx:69-72`). Card-level loading is a single short line, not a spinner. In-row dropdown items use `<DropdownMenuItem status="pending" pendingLabel="Removing...">`; the menu item handles its own pending state.

Empty states are short noun phrases. Centered, muted, one or two lines. Sessions screen pairs the empty noun with a single ghost button to navigate back (`packages/app/src/screens/sessions-screen.tsx:74-81`); that pairing is the maximum elaboration. Illustrations and CTAs disguised as empty states are wrong.

Inline errors are a single sentence in `palette.red[300]` `xs`, sitting under the field or inside the card it relates to (`packages/app/src/screens/settings/providers-section.tsx:115-119`).

Page-level alerts — informational notices, success confirmations, warnings, or recoverable errors that need a small visible block on the page — use `<Alert>` (`packages/app/src/components/ui/alert.tsx`). Variants: `default`, `info`, `success`, `warning`, `error`. The chrome is quiet by design: a 1px tinted border, transparent background, a small variant-tinted icon, the title in the variant accent, the description in `foregroundMuted`. Actions go in the `children` slot as `<Button variant="outline" size="sm">` — recovery actions are low-frequency and outline keeps them quiet alongside the alert's accent (`packages/app/src/screens/project-settings-screen.tsx`). One `<Alert>` at a time per region.

Sidebar callouts — cross-cutting alerts that apply across the whole app, like worktree setup, Rosetta install, and desktop update available — register through `useSidebarCallouts()` and render in the left sidebar via `<SidebarCallout>` (`packages/app/src/components/sidebar-callout.tsx`). The chrome (top-border-only, full-width action buttons) is tuned for that ~280px column. Canonical sources: `packages/app/src/components/worktree-setup-callout-source.tsx`, `packages/app/src/desktop/updates/rosetta-callout-source.tsx`, `packages/app/src/desktop/updates/update-callout-source.tsx`. Never import `<SidebarCallout>` into a page — that's what `<Alert>` is for.

Imperative errors are `Alert.alert("Error", "Unable to ...")` (the React Native `Alert` API, not this component) for failures that interrupt the flow and have no place on the page.

Disabled state is `opacity: theme.opacity[50]` on the outer pressable. Color changes for disabled state are wrong; a disabled button is the same button, dimmer.

Partial failure (a list mostly fine but one source errored) is a bordered banner above the list, listing each failure in red-300 `xs` (`packages/app/src/screens/projects-screen.tsx:151-159`). The list still renders.

State surfaces at the smallest scope it affects. Field error stays under the field; page error is a banner; flow-stopping error is an `Alert`.

---

## 11. List rows

The row anatomy is a content column with an optional trailing slot. Inside a card the row is `settingsStyles.row`. Inside a sidebar list the row carries its own padding and `borderRadius.lg` per item (`packages/app/src/components/sidebar-workspace-list.tsx:2614-2625`).

Rows that drill into a detail lead with a chevron in the trailing slot (`ChevronRight`, `iconSize.sm`, `foregroundMuted`). The whole row is the `<Pressable>`. Pair-device row (`packages/app/src/screens/settings/host-page.tsx:644-668`), provider row (`packages/app/src/screens/settings/providers-section.tsx:92-132`), project row in the projects list. Chevron means navigation.

侧栏菜单使用 `typography="sidebar"`，嵌套菜单继承该作用域，实际浮层根保留 `SIDEBAR_TYPOGRAPHY_DATASET`，避免 Portal 丢失字号变量；菜单文字与会话悬停卡片均使用 `fontSize.sidebar`。自定义分组放在工作区目录外层，标题采用 `COMPACT_LABEL_DATASET` 保留侧栏字号 80% 的中等字重（`medium`）与低对比度辅助前景色（悬停/拖动提亮），移除了易混同目录的文件夹图标；折叠箭头置左并与吸顶工作区标题左对齐，右侧紧随分组名称与等宽数字计数微胶囊（非空组带低对比度底色，空组静默展示），使自定义组与“未分组”的左侧结构严格垂直对齐；展开的成员区在折叠箭头中心下方垂落 1 像素纵向树形引导线（悬停分组标题时轻微提亮），空分组以紧凑辅助文案紧贴引导线呈现；首个分组紧接吸顶标题，后续分组上方使用内收细分隔线与 8 像素呼吸留白区分层次，不添加重边框卡片。桌面标题行高 28 像素、触控保留 44 像素命中区，整行统一承接悬停圆角底色；标题行同时作为短按展开/收起与拖动排序入口——桌面鼠标沿用列表统一的 6 像素移动激活（悬停右侧显现轻量抓手提示、拖动期间切换 `grabbing` 与浮层描边并屏蔽松手尾随点击误折叠），触控与移动端仍使用长按激活。网页端拖动时仅临时隐藏被拖动分组自身的成员、配合指针感知碰撞判定与实时重测，避免兄弟分组塌缩导致拖动项跳离光标；原生端继续在拖动时折叠全部成员以便快速落位。菜单不提供上移、下移，只在自定义组中保留改名和删除，桌面悬停或聚焦时显示，触控端常显；“未分组”参与同一排序列表但不显示操作菜单。排序保存期间展示待保存顺序并禁止重复提交，失败回到原顺序并在列表内保留重试入口。新建和改名复用 360 像素宽的单字段名称弹窗，重名等校验就近显示。分组名称弹窗由侧栏持有，不能挂在关闭即卸载的菜单项内；从工作区目录菜单创建时，创建与整目录归类一次保存，会话菜单不提供归组入口。
Kebab menus (`<DropdownMenu>` with `<MoreVertical size={14} />` trigger) are for actions on the row, not navigation. Trigger style: `padding: 2`, `borderRadius: 4`, hover background `surface2`. Menu position: `align="end"`. Items use `<DropdownMenuItem leading={<Icon size={14} color={foregroundMuted} />} ...>`. Visibility is `isHovered || isTouchPlatform` — hover-revealed on web, always visible on native (`packages/app/src/components/sidebar-workspace-list.tsx:684-770`).

A row may carry both a chevron and a kebab when both navigation and row-level actions apply. Chevron sits at the end; kebab sits before it.

Switches and segmented controls also sit in the trailing slot. A row that both navigates and toggles is a `<Pressable>` with a `<Switch>` in the trailing slot — the switch calls `event.stopPropagation()` so the row press does not fire (`packages/app/src/screens/settings/providers-section.tsx:92-132`). Sidebar items that hold a status dot, a count, and a kebab follow the same rule (`packages/app/src/components/sidebar-workspace-list.tsx`).

左侧栏上下操作区沿用同一界面字族和主题色，主操作、次级导航、底部动作分别按界面字号的 93.75%、81.25%、87.5% 缩放，图标与文字在同一行居中。主操作左对齐，图标单独内嵌，快捷键靠右，闲置时不改变宽度；次级导航与底部工具采用内收的低对比度托盘，只有当前页、已展开、悬停或按压有高亮。底部“添加项目”与右侧工具分组独立，窄栏不足时切换成有提示的图标按钮；紧凑触控端上下操作保留至少 44 像素点击区和系统安全区。不改变工作区列表密度或窗口拖动区域。

Selected state on rows in a desktop list+detail uses `surfaceSidebarHover` as the background (`packages/app/src/screens/projects-screen.tsx`). Selected state on rows in the sidebar list uses `surface2` (`packages/app/src/components/agent-list.tsx:563-571`).

---

## 12. Status pills and badges

Status pills are `palette.<color>[300]` foreground on a 10%-alpha background of the same color. Success uses green, warning uses amber, danger uses red, muted uses zinc. The `<StatusBadge>` primitive (`packages/app/src/components/ui/status-badge.tsx`) is canonical.

Status dots — the small filled circles next to a host or agent name — are `borderRadius.full` filled with the status color (`statusSuccess`, `statusWarning`, `statusDanger`, or `foregroundMuted`). They sit in the trailing slot of a sidebar row or as a leading marker on a status pill.

The bespoke pills in `packages/app/src/screens/settings/host-page.tsx:97-116`, `packages/app/src/components/agent-list.tsx:607-632`, and `packages/app/src/components/sidebar-workspace-list.tsx:2889-2894` are drift to be removed. New code uses `<StatusBadge>`.

---

## 13. Forbidden

- `fontWeight.medium` on row titles, body text, button labels, badge text, or `<SidebarCallout>` titles. Medium is reserved for the structural-label tier described in §3 — section labels, modal/sheet titles, dense metadata emphasis, and tight action labels. Anything else is `normal`. `<ScreenTitle>` is responsive `400/300` and is never overridden.
- `<Pressable>` wrapping `<Text>` to make a button. `<Button>` exists.
- Bare `<Text>` for a section header inside settings. `<SettingsSection>` exists.
- A "Settings" CTA on a detail page. Detail pages are settings; settings is reached from the sidebar, the host entry, or a row's kebab menu.
- The word "checkout" in UI strings or identifiers. The term is "workspace".
- New color tokens or hardcoded hex outside the palette. Status pill rgba backgrounds are the documented pattern (§12), not a license.
- Placeholder text dimmed beyond `foregroundMuted`. No extra opacity, no italics, no ghost-text.
- `onPointerEnter` and `onPointerLeave`. They do not fire on native iOS. Hover uses Pressable's `onHoverIn`/`onHoverOut` gated with `isHovered || isCompact || isNative`.
- Raw DOM APIs without an `isWeb` guard.
- Spacing values outside the scale. `padding: 20` and `gap: 10` are wrong.
- Color changes for disabled state. Opacity only.
- Destructive actions without `confirmDialog`. Restart, remove, and future destructive actions are confirmed. Archive workspace is confirmed only when its worktree backing reports uncommitted changes or unpushed commits; otherwise it archives immediately.
- Bespoke status pills. `<StatusBadge>` is the pill primitive.
- Raw `Modal` for a focused task. `<AdaptiveModalSheet>` is the modal primitive.
- Importing `ActivityIndicator` directly. `<LoadingSpinner>` is the loading primitive.

---

## 14. Canonical surfaces by pattern

| Pattern                                             | Reference                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List+detail (compact stack, desktop sidebar+pane)   | `packages/app/src/screens/settings-screen.tsx`, `packages/app/src/screens/projects-screen.tsx`                                                                                                                                                                                                           |
| Detail card+row                                     | `packages/app/src/screens/settings/host-page.tsx`, `packages/app/src/screens/settings/providers-section.tsx`                                                                                                                                                                                             |
| Section grouping inside a card list                 | `packages/app/src/screens/settings/settings-section.tsx`                                                                                                                                                                                                                                                 |
| Form modal (label + input fields, primary + cancel) | `packages/app/src/components/add-host-modal.tsx`, `packages/app/src/components/pair-link-modal.tsx`, `packages/app/src/components/project-picker-modal.tsx`                                                                                                                                              |
| Destructive confirmation                            | `confirmDialog` invoked from `packages/app/src/screens/settings/host-page.tsx:541-547`                                                                                                                                                                                                                   |
| Centered hero / first-run                           | `packages/app/src/components/welcome-screen.tsx`                                                                                                                                                                                                                                                         |
| Sidebar list (workspaces, hosts)                    | `packages/app/src/components/sidebar-workspace-list.tsx`, `packages/app/src/components/left-sidebar.tsx`                                                                                                                                                                                                 |
| Live list of items with sections (agents)           | `packages/app/src/components/agent-list.tsx`                                                                                                                                                                                                                                                             |
| Historical list (sessions)                          | `packages/app/src/screens/sessions-screen.tsx`                                                                                                                                                                                                                                                           |
| Workspace pane (multi-tab, split)                   | `packages/app/src/screens/workspace/workspace-screen.tsx`                                                                                                                                                                                                                                                |
| Composer / message input                            | `packages/app/src/components/composer.tsx`, `packages/app/src/components/message-input.tsx`                                                                                                                                                                                                              |
| Pane chrome with single bottom border               | `packages/app/src/components/git-diff-pane.tsx`, `packages/app/src/components/file-explorer-pane.tsx`, `packages/app/src/components/terminal-pane.tsx`                                                                                                                                                   |
| Page-level alert (info / success / warning / error) | `packages/app/src/components/ui/alert.tsx`, `packages/app/src/screens/project-settings-screen.tsx`                                                                                                                                                                                                       |
| Sidebar callout (cross-cutting alert)               | `packages/app/src/components/sidebar-callout.tsx`, `packages/app/src/contexts/sidebar-callout-context.tsx`, `packages/app/src/components/worktree-setup-callout-source.tsx`, `packages/app/src/desktop/updates/rosetta-callout-source.tsx`, `packages/app/src/desktop/updates/update-callout-source.tsx` |
| Searchable picker                                   | `packages/app/src/components/ui/combobox.tsx`, `packages/app/src/components/branch-switcher.tsx`                                                                                                                                                                                                         |
| Trigger-anchored menu                               | `packages/app/src/components/ui/dropdown-menu.tsx` (used in `sidebar-workspace-list.tsx`, theme picker)                                                                                                                                                                                                  |
| Right-click / long-press menu                       | `packages/app/src/components/ui/context-menu.tsx` (used in `sidebar-workspace-list.tsx`)                                                                                                                                                                                                                 |
| Headers (back, screen, menu)                        | `packages/app/src/components/headers/back-header.tsx`, `screen-header.tsx`, `menu-header.tsx`                                                                                                                                                                                                            |

## 15. Motion

Motion is tokenized in `packages/app/src/styles/motion.ts` — durations, easings, spring presets, and press scales. Animation code imports from there; hardcoded duration literals in animation contexts are wrong.

Durations: `instant` 60ms (exit, micro feedback), `fast` 120ms (menus and toasts), `base` 200ms (toggles, hover, focus transitions), `slow` 300ms (block entrances), `reveal` 450ms (message emphasis). Easings are three curves — `standard` (decelerate, ≈ easeOutQuart), `snap` (fast start, decisive settle), `overshoot` (slight 1.3× bounce) — usable as `Easing.bezier(...MOTION_BEZIER.x)` on Reanimated/Animated or `MOTION_EASING_CSS.x` in web CSS. Springs: `press` 600/30, `card` 320/28, `bouncy` 380/18, `drag` 1200/80/mass 0.1.

Press feedback is a scale, not an opacity dip: `MOTION_PRESS_SCALE.button` (0.95) for text buttons, `MOTION_PRESS_SCALE.iconButton` (0.92) for small circular icon buttons. Disabled stays opacity-only (§10); never combine a large opacity change with the scale.

Stream entrance animations play only when an item arrives live. History restore, pagination, reconnect snapshots, and virtualization remounts never replay them, and every new animation carries a `useReducedMotion`/`AccessibilityInfo` fallback. The installed Reanimated `Keyframe` has no custom easing, so menu enter/exit keeps its default easing and only tokenized durations.

展开/收起共用 `components/ui/disclosure`：内容展开 200 毫秒、收起 120 毫秒，使用 standard 减速曲线，不弹跳；箭头连续旋转，快速反向操作从当前进度接续。网页使用 CSS Grid 自然尺寸过渡，原生使用 UI 线程的高度与透明度过渡；收起结束后卸载正文，过渡中禁用收起内容的交互与无障碍访问。系统减少动态效果时直接切换，初次挂载、历史恢复和流式正文更新不重播展开入场。适用于工具详情、任务列表、图片与侧栏分组；虚拟对话的“用时”开合保留箭头旋转。网页版和 Electron 在分割线下方使用两个不参与布局的临时绘制层：过程跟随共同边界揭开，后续回复同步下移；收起时反向合拢。展开 200 毫秒，收起 120 毫秒，短过程按回复的实际位移，超长过程的位移最多到视口底边；快速反向沿用同一位置。真实行和占位一次切换，层内不做高度动画；主动滚动、入口离屏或切换面板时释放临时层，减少动态效果时直接切换。虚拟文件列表仅转动箭头，两者都保留滚动锚点与按需渲染。

---

## 二开对话外观

- 对话正文、回合尾部、附件与输入框共用 `MAX_CHAT_CONTENT_WIDTH = 738`；文件预览和表单仍使用 820 像素上限。窄屏随可用宽度收缩，不强制固定宽度。
- 默认 Dark 使用炭黑画布、略灰侧栏和输入面、低饱和蓝灰工作区选中态；状态色与其他主题的背景不受这套配色影响。侧栏普通文字比正文降低 8% 对比度，辅助灰字不重复弱化，用户的文字亮度设置仍生效。
- 下拉浮层使用圆角表面、内缩选项和带勾的灰色选中行，不使用强调色大片填充。到底部入口是无阴影的 32 像素细箭头圆钮，扩大命中范围而不放大视觉体积。

定时发送使用发送按钮的右键或长按菜单，不添加常驻控件；分钟设置仅在小型弹窗或紧凑底部面板中展示。输入框上方待发送项采用辅助文字的一行摘要与操作菜单，失败原因在摘要下方明确显示。创建失败时保留原草稿与附件。取消定时发送先下载图片，再取消服务端消息，成功后将正文与完整附件追加回输入框，不覆盖新草稿。桌面设置浮层只保留右上角关闭按钮，使用共享 `lg` 尺寸的 44 像素点击区和 20 像素图标，移动端全屏导航保留返回。

对话与 Markdown 文档引用块使用细边框和轻微灰底，内边距 12×8 像素，不使用粗亮侧边条。输入工具栏左侧依次为加号、模型与强度共用按钮、权限；模型名后以点号分隔强度，无可选强度时不显示后缀。权限入口在所有密度下保留图标与当前模式文字，右侧为上下文、语音工具与发送/停止；完全访问统一使用中性 `ShieldOff` 图标。输入占位为 `Ask anything`。模型及权限按钮最小高 20 像素，单行模型名、强度、权限及命令中心条目统一按字号约 1.45 倍保留行高，避免 `g`/`p`/`q`/`y` 等下伸笔画或大字号被单行裁切；悬停、按下和展开均不铺背景色；桌面保留外扩点击区，移动模型按钮保留 44 像素触控范围。模型与权限之间留 8 像素，模型弹窗锚定在共用按钮上方 8 像素；打开状态由输入框外层的稳定控制组件持有，悬停离开不作为主动关闭条件；点击外部、Escape 和切换会话负责关闭，Escape 不同时中断回复。已有会话使用当前提供方的单列模型菜单，新会话保留星标/提供方图标栏；模型行 32 像素、名称跟随界面字号（默认 16 像素），搜索按目录规模显示，不展示 Ctrl 数字徽标。收藏置顶并保留拖动排序，主机级偏好保存在当前客户端；不再提供 Agent 预设配置。长模型名在列表单行省略，悬停仅显示一次完整名称，不另列内部标识；提示采用界面字号 81.25%（默认 13 像素）及 6×2 像素内边距。思考设置放在模型弹窗的模型列表下方，小视口为其预留高度，继续使用分档滑轨，Fast 开关以纯闪电按钮放在其右上角，仅在提供方支持时出现；普通档位的轨道、已选填充与滑块均为紫色，鼠标拖动不显示轨道描边，键盘焦点仅标记滑块；最高档仅在滑轨内显示蓝紫渐变与细粒子，工具栏不再显示独立思考按钮，也不渲染输入框粒子或紫色底色。关闭浮层、离屏和后台暂停粒子，减少动态效果时只保留静态滑轨。模型、权限按钮均不在文字、图标及其外侧留白铺选中底色；名称、强度采用统一文字行框，模型按钮不显示右侧下拉箭头，点击仍打开模型与思考设置。窄屏工具栏上排保留加号、模型与强度、完整权限模式，下排靠右保留上下文、语音和发送入口，不挤出屏幕。第三方服务商注入与其他提供方选项保留在模型菜单的更多入口。移动端保留原有底部面板，收藏与排序的查询和错误提示在调用者上下文中读取，再将状态传入独立浮层根，不能在隔离面板内重新读取 Toast 或 Query 上下文；模型行与星标、抓手保留 44 像素触控区域。Fast 状态在两端首层模型入口用模型名称前的黄色闪电表达。滑轨绘制层按圆角裁剪，滑块的 28 像素高度计入设置区域，不向卡片边缘溢出。主机筛选独立放在工作区标题操作区，保留显示偏好中的项目筛选与分组设置。

动效统一走 `styles/motion.ts` 的时长、曲线与弹簧 token；按压反馈为缩放（文本按钮 0.95、小圆形图标钮 0.92），禁用态保持纯透明度。Claude 主题对齐 Claude Desktop 暖色阶梯：表面、侧栏、边框与文字换成暖炭黑与暖中性色，陶土色强调不变。桌面与 Electron 的输入框采用单层 1px 边框叠加极淡环境影，聚焦与失焦使用同一边框和环境影，不增加选中描边或聚焦光晕；键盘焦点、输入快捷键和原生输入行为保持不变。

原生回合错误由回合底部统一展示，位于最后一段回复与操作栏之间，不放在过程入口中；展开或收起过程不改变错误的归属。

命令、思考等单条工具详情在时间线内展开时使用无边框、无卡片底色的内容块，正文缩进对齐标题文字；保留独立折叠、代码高亮、差异语义色及双轴滚动，详情面板仍沿用原样式。

## 原生插件中心

Codex 与 Claude Code 共用占窗口面积 90% 的可关闭浮层，宽、高均按窗口对应尺寸的 `√0.9`（约 94.87%）缩放；固定标题栏承载主机选择与详情返回导航，不设置额外固定像素宽度上限。中央目录图标 34 像素、详情图标 52 像素；文字 14 像素、说明 13 像素，已安装栏文字 15 像素、图标 22 像素，顶部按钮同步收紧。提供方切换与主机选择同处标题栏，窄屏不能挤出关闭入口；目录与详情仍按浮层实际宽度使用单双栏和已安装侧栏。两套数据保持独立缓存，真实图标缺失时用一致的通用图标，不给不同提供方伪造品牌素材。Claude Code 的安装范围紧邻当前操作内容，项目路径明确指向所选主机，不借用客户端本机目录；命令级确认单独展示原生资料，取消不触发执行。

## 对话过程与 Git 数量标记

用时下方横线与上下文压缩横线自身只占 1 像素，由同一分割线设置控制额外上下留白；无标签横线不能放进固定行高轨道，设置为 0 时不再残留半行空白。压缩标签只保留自身文字行高，这部分属于内容高度，不伪装成设置留白。命令、编辑、命令组、图像及用时入口统一使用 12 像素可见图标，展开箭头不再额外缩放，不缩小原有行高或点击区。命令、命令组标题与“已查看图像”使用相同文字行高；图像入口按过程项处理，不叠加普通消息间距。命令组详情不在首条命令前再次增加顶部 padding。 网页命令组展开后采用细竖线与小幅缩进，命令标题省去重复的 Shell 前缀，子命令不显示展开箭头，点击命令行仍可展开收起；输出独立放在低对比度圆角表面，不再重复显示 Shell 标题，底部不再显示成功、运行中等状态行，也不保留该行空白；命令标题的运行反馈与真实失败信息照常显示。详情里的工具错误仅以 12 像素警示图标和一行状态提示标记，具体原因用普通文本换行；不重复显示输出里已有的原因或通用 JSON 包装。思考摘要通过 Markdown 渲染加粗、段落等格式，不在界面中裸显成对星号；普通工具输出保持原始文本，复制和保存内容不改写。思考与其他工具详情继续使用无边框布局；输出两轴共用滚动视口。

Git 更改数量的一两位数字使用不可压缩的正圆标记，多位数字保留完整数值并扩展为紧凑胶囊。数字沿用界面字体、正文 75% 的字号和等宽数字，行高覆盖整个徽标高度，使文字上下左右居中；资源标题行使用最小高度，允许跟随界面字号增高，不能反向压扁标记。

## 按溢出程度显示滚动条

网页与桌面应用按每个轴的内容长度判断，超过可视长度的 1.25 倍才显示滑块，等于阈值仍隐藏。隐藏只把滑块设为透明，保留轨道宽度与原生滚动映射，不能通过切换 `overflow` 或移除轨道造成内容跳动。滑块按原生的可视区/内容比例缩放，长度随内容增加先快后慢收敛；不压成固定长度的装饰滑块。动态文字、图片加载、区域增删与窗口尺寸变化只重新测量受影响的滚动区域；新子树发现、滚动区域重新观察和几何读取按帧去重，先批量读取、再统一写入显示属性，不能在 MutationObserver 中逐节点交替读写布局；卸载时释放观察器。

问答卡片最大宽 560 像素，标题与选项 14 像素、说明 13 像素，外层统一拥有 12 像素内边距，不在标题和问题导航再次缩进。选项行桌面至少 34 像素、手机至少 44 像素，手机输入字号至少 16 像素；单选、多选、导航、补充输入和提交行为保持不变。
