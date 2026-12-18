# CH-208 Web 图片上传组件 axe 结果（axe-core 4.14.0，wcag2a/2aa/21a/21aa/22aa）

本地 `pnpm dev:web`（端口 5188，API 4018 + 本地 MinIO）。共 84 张，违规合计 0。

成功态截图用浏览器内拦截把 presign 的 publicUrl 换成 https://img.cardhub.test/…（本地 MinIO 返回 http，表单只接受 https），只用于截图。

| 截图 | 违规数 | 横向滚动 | html lang |
|---|---|---|---|
| card-empty-1440-en.png | 0 | 否 | en-US |
| card-empty-1440-zh.png | 0 | 否 | zh-CN |
| card-empty-375-en.png | 0 | 否 | en-US |
| card-empty-375-zh.png | 0 | 否 | zh-CN |
| card-notconfigured-1440-en.png | 0 | 否 | en-US |
| card-notconfigured-1440-zh.png | 0 | 否 | zh-CN |
| card-notconfigured-375-en.png | 0 | 否 | en-US |
| card-notconfigured-375-zh.png | 0 | 否 | zh-CN |
| card-putfail-1440-en.png | 0 | 否 | en-US |
| card-putfail-1440-zh.png | 0 | 否 | zh-CN |
| card-putfail-375-en.png | 0 | 否 | en-US |
| card-putfail-375-zh.png | 0 | 否 | zh-CN |
| card-success-1440-en.png | 0 | 否 | en-US |
| card-success-1440-zh.png | 0 | 否 | zh-CN |
| card-success-375-en.png | 0 | 否 | en-US |
| card-success-375-zh.png | 0 | 否 | zh-CN |
| card-toolarge-1440-en.png | 0 | 否 | en-US |
| card-toolarge-1440-zh.png | 0 | 否 | zh-CN |
| card-toolarge-375-en.png | 0 | 否 | en-US |
| card-toolarge-375-zh.png | 0 | 否 | zh-CN |
| card-uploading-1440-en.png | 0 | 否 | en-US |
| card-uploading-1440-zh.png | 0 | 否 | zh-CN |
| card-uploading-375-en.png | 0 | 否 | en-US |
| card-uploading-375-zh.png | 0 | 否 | zh-CN |
| card-wrongtype-1440-en.png | 0 | 否 | en-US |
| card-wrongtype-1440-zh.png | 0 | 否 | zh-CN |
| card-wrongtype-375-en.png | 0 | 否 | en-US |
| card-wrongtype-375-zh.png | 0 | 否 | zh-CN |
| series-empty-1440-en.png | 0 | 否 | en-US |
| series-empty-1440-zh.png | 0 | 否 | zh-CN |
| series-empty-375-en.png | 0 | 否 | en-US |
| series-empty-375-zh.png | 0 | 否 | zh-CN |
| series-notconfigured-1440-en.png | 0 | 否 | en-US |
| series-notconfigured-1440-zh.png | 0 | 否 | zh-CN |
| series-notconfigured-375-en.png | 0 | 否 | en-US |
| series-notconfigured-375-zh.png | 0 | 否 | zh-CN |
| series-putfail-1440-en.png | 0 | 否 | en-US |
| series-putfail-1440-zh.png | 0 | 否 | zh-CN |
| series-putfail-375-en.png | 0 | 否 | en-US |
| series-putfail-375-zh.png | 0 | 否 | zh-CN |
| series-success-1440-en.png | 0 | 否 | en-US |
| series-success-1440-zh.png | 0 | 否 | zh-CN |
| series-success-375-en.png | 0 | 否 | en-US |
| series-success-375-zh.png | 0 | 否 | zh-CN |
| series-toolarge-1440-en.png | 0 | 否 | en-US |
| series-toolarge-1440-zh.png | 0 | 否 | zh-CN |
| series-toolarge-375-en.png | 0 | 否 | en-US |
| series-toolarge-375-zh.png | 0 | 否 | zh-CN |
| series-uploading-1440-en.png | 0 | 否 | en-US |
| series-uploading-1440-zh.png | 0 | 否 | zh-CN |
| series-uploading-375-en.png | 0 | 否 | en-US |
| series-uploading-375-zh.png | 0 | 否 | zh-CN |
| series-wrongtype-1440-en.png | 0 | 否 | en-US |
| series-wrongtype-1440-zh.png | 0 | 否 | zh-CN |
| series-wrongtype-375-en.png | 0 | 否 | en-US |
| series-wrongtype-375-zh.png | 0 | 否 | zh-CN |
| trade-empty-1440-en.png | 0 | 否 | en-US |
| trade-empty-1440-zh.png | 0 | 否 | zh-CN |
| trade-empty-375-en.png | 0 | 否 | en-US |
| trade-empty-375-zh.png | 0 | 否 | zh-CN |
| trade-notconfigured-1440-en.png | 0 | 否 | en-US |
| trade-notconfigured-1440-zh.png | 0 | 否 | zh-CN |
| trade-notconfigured-375-en.png | 0 | 否 | en-US |
| trade-notconfigured-375-zh.png | 0 | 否 | zh-CN |
| trade-putfail-1440-en.png | 0 | 否 | en-US |
| trade-putfail-1440-zh.png | 0 | 否 | zh-CN |
| trade-putfail-375-en.png | 0 | 否 | en-US |
| trade-putfail-375-zh.png | 0 | 否 | zh-CN |
| trade-success-1440-en.png | 0 | 否 | en-US |
| trade-success-1440-zh.png | 0 | 否 | zh-CN |
| trade-success-375-en.png | 0 | 否 | en-US |
| trade-success-375-zh.png | 0 | 否 | zh-CN |
| trade-toolarge-1440-en.png | 0 | 否 | en-US |
| trade-toolarge-1440-zh.png | 0 | 否 | zh-CN |
| trade-toolarge-375-en.png | 0 | 否 | en-US |
| trade-toolarge-375-zh.png | 0 | 否 | zh-CN |
| trade-uploading-1440-en.png | 0 | 否 | en-US |
| trade-uploading-1440-zh.png | 0 | 否 | zh-CN |
| trade-uploading-375-en.png | 0 | 否 | en-US |
| trade-uploading-375-zh.png | 0 | 否 | zh-CN |
| trade-wrongtype-1440-en.png | 0 | 否 | en-US |
| trade-wrongtype-1440-zh.png | 0 | 否 | zh-CN |
| trade-wrongtype-375-en.png | 0 | 否 | en-US |
| trade-wrongtype-375-zh.png | 0 | 否 | zh-CN |

## 设计修复后重拍（head 646283c0）

后台系列、卡牌表单成功态 8 张（1440/375、zh/en）已覆盖同名文件。违规合计 0，无横向滚动。

| 截图 | 违规数 | 横向滚动 | html lang | 预览 alt | 替换/移除在预览下方 |
|---|---|---|---|---|---|
| series-success-1440-zh.png | 0 | 否 | zh-CN | 封面预览 | 是 |
| series-success-1440-en.png | 0 | 否 | en-US | Cover preview | 是 |
| series-success-375-zh.png | 0 | 否 | zh-CN | 封面预览 | 是 |
| series-success-375-en.png | 0 | 否 | en-US | Cover preview | 是 |
| card-success-1440-zh.png | 0 | 否 | zh-CN | 卡图预览 | 是 |
| card-success-1440-en.png | 0 | 否 | en-US | Card art preview | 是 |
| card-success-375-zh.png | 0 | 否 | zh-CN | 卡图预览 | 是 |
| card-success-375-en.png | 0 | 否 | en-US | Card art preview | 是 |
