# 第三方组件声明

本项目本身采用 MIT License。运行与构建使用的主要第三方组件包括：

- Electron、React、Vite、Vitest、Zustand、Zod、Undici、YAML、Lucide、Testing Library、Playwright 与 electron-builder；各自许可证以安装包内的依赖元数据为准。
- Codex CLI 由 OpenAI 发布并采用 Apache-2.0 License。本项目不捆绑 Codex CLI，仅通过官方 App Server 协议连接用户自行安装的版本。
- Mihomo/Clash Verge Rev 由各自项目维护。本项目只连接用户本机启用的控制接口，不打包其程序、配置或订阅。
- 可选天气使用 [Open-Meteo](https://open-meteo.com/) API。天气数据按 CC BY 4.0 提供；应用仅展示当前条件并在天气标签与文档中标注来源，不表示 Open-Meteo 对本项目背书。
- 可选 Tibo 简报访问 `nitter.net` 与 `nt.vern.cc` 提供的 Nitter 公开 RSS。Nitter 为 AGPL-3.0 开源项目；本应用不捆绑、修改或分发 Nitter 代码，只作为网络客户端读取公开订阅源。公开内容的显示与原帖链接仍应遵守 X 的内容展示要求。

“Codex”“ChatGPT”“OpenAI”以及其他名称和标识归其各自权利人所有。本项目是非官方开源工具，与 OpenAI 不存在隶属或背书关系。
