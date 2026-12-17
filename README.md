# B站字幕提取器（BSE）

在 B 站普通视频播放器字幕菜单中增加 **「下载字幕 >」** 入口，一键导出或复制当前视频已有的 CC / AI 字幕。

## 安装

先安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey），然后点击安装：

👉 **[安装 bse.user.js](https://raw.githubusercontent.com/AXARINE/bse/main/bse.user.js)**

## 功能

- **原生级界面与过渡动画**：在播放器「字幕设置 >」下方追加「下载字幕 >」，切换面板自带同款平滑展开与滑动动画，下拉框、复选框与按钮完全对齐原生「字幕设置」。
- **下载与直接复制**：支持导出为 `TXT`（可选包含时间轴）/ `SRT` / `JSON` 文件，也支持点击「直接复制」一键写入剪贴板。
- **自由选择字幕轨**：默认优先当前选中的语种，也可以在面板下拉框里直接切换视频的其它字幕语言。
- **本地运行**：复用页面登录态，仅请求 B 站及字幕 CDN 接口，不上传任何数据。

## 适用范围

- 支持普通投稿视频页（`https://www.bilibili.com/video/*`，含分 P 视频）。
- 不包含番剧（`/bangumi/play/*`）与播单（`/list/*`）。

## License

[GPL-3.0-or-later](./LICENSE)
