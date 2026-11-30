# Daily Tools · 设计契约 v3「工作台」

> 结构在 v3 重做：不再是一页一个落地页，而是**左侧常驻导航 + 右侧工作区**的应用骨架。
> 颜色只有一个来源 `src/tokens.less`；页面样式里不出现裸色值。

---

## 1. 骨架

```
.app-frame（100dvh，grid：--rail-w / 1fr）
├── .rail                 左侧常驻导航（品牌 + 总览 + 4 个工具 + 本地优先）
└── .frame-main
    ├── .mobile-bar       ≤939px 顶栏（品牌 + 可横滑工具 chips）
    └── <route />
        └── .page         padding: 0 var(--pad-x) 20px
            ├── .page-head      78px 高，底部发丝线，左标题右操作
            └── .page-body      flex:1，工具页据此把工作区撑满视口
```

- 尺寸：`--rail-w: 248px`，`--pad-x: 28px`，`--head-h: 78px`
- 工具页工作区 `flex: 1`，桌面端**不整页滚动**，滚动发生在面板内部
- 总览页 `homeBody` 网格：工具列表（行高 `clamp(96px, 12.5vh, 122px)`）+ 右栏 302px + 底部流程带

### 断点

| 宽度 | 行为 |
|---|---|
| ≥1180 | 完整侧栏（序号 + 图标 + 名称 + 英文标签） |
| 940–1179 | 侧栏收成 72px 图标栏，仅图标（`title` 提供提示） |
| ≤939 | 侧栏隐藏，改顶部 sticky 栏 + 横滑 chips；页面恢复自然滚动 |
| ≤700 | 总览行隐藏序号与运行方式，说明换行；流程带转单列 |

---

## 2. 页面解剖

| 区域 | 内容 | 规则 |
|---|---|---|
| 页头 kicker | `01 / OCR · 浏览器识别` | 等宽 9.5px，序号用强调色 `#2440C8` |
| 页头标题 | 工具名，21px / 660 | 与说明同一基线，间距 13px |
| 页头说明 | 一句话功能，12px / `#5A6070` | 最长 560px，自动换行 |
| 页头右侧 | 状态 chip + 主/次操作 | 状态色由 `data-state` 决定 |
| 工作区 | 面板组 | 圆角 12，发丝线边框，`shadow-2` |
| 面板头 | 名称 + 元信息 | 高 56–88px，浅灰底 `#F4F5F8`，底部发丝线 |

---

## 3. 颜色（唯一来源 tokens.less）

| 用途 | Token | 值 |
|---|---|---|
| 工作区底色 | `@canvas` | `#F5F6F8` |
| 面板 | `@surface` | `#FFFFFF` |
| 槽位 / 表头 | `@surface-sunken` | `#F4F5F8` |
| 侧栏 | `@rail` | `#FBFBFD` |
| 主文字 | `@ink` | `#12141A` |
| 说明 | `@muted` | `#5A6070`（白底 6.5:1） |
| 微标注 | `@faint` | `#878D9C`（仅 9–10px 等宽） |
| 强调 / 实底 / 浅底文字 | `@accent` / `@accent-solid` / `@accent-strong` | `#2F5BFF` / `#2F5BFF` / `#2440C8` |
| 强调软底 | `@accent-soft` / `@accent-wash` | `#E7EDFF` / `#F2F5FF` |
| 成功 | `@success` | `#0F7A58` |
| 危险 | `@danger` | `#CF3A2E` |

语义边界：绿只表示成功/本地，红只表示错误/危险，蓝承担全部品牌与交互强调。

---

## 4. 字体与字阶

| 角色 | 字号 / 字重 | 字体 |
|---|---|---|
| 页头标题 | 21 / 660 / -0.012em | 无衬线 |
| 面板大标题 | 25–27 / 650 | 无衬线 |
| 正文 / 说明 | 11.5–12 / 400 / 1.6–1.7 | 无衬线 |
| 控件文字 | 11–12 / 600 | 无衬线 |
| 元信息、序号、kicker | 8.5–10 / 500 / 0.1em | 等宽 |

中文不做紧排：正文与标题字距不小于 `-0.014em`。

---

## 5. 形状与间距

- 圆角：容器 12 / 控件 8 / 嵌套 6 / 药丸 999
- 阴影三档：`shadow-1` 静置、`shadow-2` 工作区、`shadow-3` 浮层
- 间距基数 4；页头下 16，面板间 14–18，面板内 14–20
- 状态 chip 高 27；按钮高 33（移动 35）；主按钮蓝实底 + 蓝投影

---

## 6. 交互约定

- 侧栏选中：白底 + 发丝线 + 左侧 2px 蓝条
- 总览行悬停：底色转 `@accent-wash`，左内边距 +4px，图标砖转蓝，箭头变蓝实心
- 首页卡片/面板不加 hover 位移，避免"卡片跳动"
- 图标按钮悬停：白底 + `shadow-1`（灰底表头上仍可见）
- 结果行悬停用中性灰，选中才用强调色 + 内阴影左条

---

## 7. 文件映射

| 文件 | 职责 |
|---|---|
| `src/tokens.less` | 颜色、圆角、阴影、字体、动效（唯一变量源，不产出选择器） |
| `src/styles.less` | 仅 token 变量、reset、`.route-loading`、`--rail-w` 断点（204 行） |
| `src/components/AppShell/` | 侧栏 + 移动顶栏 + `<Outlet/>`，1179 / 939 断点 |
| `src/components/PageHeader/` | 页头（序号 / 分类 / 标题 / 说明 / 右侧插槽），939 / 600 断点 |
| `src/components/Page/` | `Page`（页面外层，`--pad-x` 留白）+ `PageBody`（内容区） |
| `src/components/Button/` | `variant: primary \| ghost \| text`，disabled 与 hover 内建 |
| `src/components/Chip/` | 页头右侧信息胶囊（日期、环境说明） |
| `src/components/StatusChip/` | `state: idle \| ready \| loading \| scanning \| working \| processing \| done \| error` + `busy` 旋转态 |
| `src/components/SectionLabel/` | 等宽大写小标注（`DESTINATION`、`INPAINT` …） |
| `src/pages/*/index.module.less` | 各工具工作区内部样式 |
| `src/pages/Home/index.*` | 总览：工具列表 + 底部使用说明条 |

样式作用域约定：**通用件做成组件（一组件一文件夹，样式跟着组件走）；页面私有类进 `pages/*/index.module.less`；`styles.less` 不再定义任何可复用类**。导航激活态用 `aria-current="page"` 选择器，不依赖全局 `.is-active`。
