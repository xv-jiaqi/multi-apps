# pr-assets/miniapp-h5-a11y

CH-251 小程序 H5 无障碍底座的 PR 证据（不合进 main）。

- keyboard/：「论坛列表」「交易列表」「我的（未登录/已登录）」逐步 Tab 截图，375 / 1440 × zh-CN / en-US（改动后）
- states/：论坛列表、交易列表的空 / 加载 / 错误 / 成功四态，375 / 1440 × zh-CN / en-US（改动后，首个 Tab 停靠点带焦点环）
- inputs/before、inputs/after：卡详情评论框、交易发布页、登录、注册、发帖页输入框聚焦截图，改前 main（ec7275f8）与改后
- me-compare/：「我的」页按钮改前改后截图与逐像素对比（compare.json）
- axe/：改前（main ec7275f8）与改后的 axe JSON（含 Tab 停靠点与 Enter / Space 触发结果）
- scripts/：生成以上证据的脚本
