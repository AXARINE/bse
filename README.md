# B站字幕提取器（BSE）

在 B 站普通视频播放器字幕菜单中增加 **「下载字幕 >」** 入口，一键导出当前视频已有的 CC / AI 字幕。

## 安装

先安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey），然后点击安装：

👉 **[安装 bse.user.js](https://raw.githubusercontent.com/AXARINE/bse/main/bse.user.js)**

## 功能

- **无缝融入原生菜单**：在播放器「字幕设置 >」下方追加「下载字幕 >」，界面与原生字幕设置保持一致。
- **多种导出格式**：
  - 纯文本（`TXT`）
  - 带时间轴文本（`TXT`）
  - 标准字幕（`SRT`）
  - 原始数据（`JSON`）
- **优先导出当前选中语种**：若已在字幕菜单切换语言，优先导出当前选中轨；否则自动选择中文非 AI / 中文 / 其它可用文字轨。
- **本地运行**：复用页面登录态，仅请求 B 站及字幕 CDN 接口，不上传任何数据。

## 适用范围

- 支持普通投稿视频页（`https://www.bilibili.com/video/*`，含分 P 视频）。
- 不包含番剧（`/bangumi/play/*`）与播单（`/list/*`）。

## License

[GPL-3.0-or-later](./LICENSE)
