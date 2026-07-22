<div align="center">

![Lymage — 私有影像库](docs/assets/lymage-hero.svg)

# Lymage

**把散落在磁盘与挂载网盘中的照片、套图和视频，整理成一座真正属于你的影像库。**

[功能亮点](#功能亮点) · [下载安装](#下载安装) · [开发运行](#开发运行) · [授权说明](#授权说明) · [English](#english)

</div>

> [!IMPORTANT]
> Lymage 是本地优先的源码可见软件，并非 OSI 定义的开源软件。个人学习、自用和非商业修改可以免费进行；任何商业使用都必须另行取得书面授权。

## 为什么是 Lymage

许多图库工具会打乱真实目录、把文件上传到云端，或要求常驻一个沉重的桌面运行时。Lymage 选择另一条路：尊重你的文件结构，在自己的 Windows 设备上完成索引、预览与浏览，并以原生托盘程序配合系统浏览器提供轻量体验。

### 功能亮点

- **目录就是秩序**：保留真实文件夹层级，不搬移、不重命名源文件。
- **智能封面**：由深到浅扫描套图，优先复用完整人脸封面，并为上层目录聚合代表图。
- **流畅浏览**：缩略图渐进加载、原图预取、图片切换缓存与沉浸式查看器。
- **照片与视频统一管理**：支持常见图片格式，并使用本地 FFmpeg 生成视频信息与预览缓存。
- **本地与挂载盘并存**：可浏览本地磁盘，以及已挂载到 Windows 文件系统的 CloudDrive 等存储。
- **局域网安全访问**：服务端机器本地免登录；其他终端必须使用由服务端管理的账号登录。
- **轻量 Windows 应用**：不包含 Electron 或 Chromium；安装后由原生托盘启动服务，双击图标在默认浏览器中打开。

## 下载安装

首个正式版发布后，可从 GitHub 仓库的 **Releases** 页面下载：

```text
Lymage-Setup-1.0.0-win-x64.exe
```

支持 Windows 10/11 x64。安装包自带固定版本的 Node.js 与 LGPL 版 FFmpeg/FFprobe，不要求用户另行安装 Node、.NET 或浏览器内核。首个版本在未取得代码签名证书前会是未签名安装包，请仅从本仓库的官方 Releases 下载，并核对发布页提供的 SHA-256。

安装后：

1. 启动 Lymage，应用会进入系统托盘并自动打开浏览器。
2. 在“媒体库管理”中选择本机可访问的目录并开始扫描。
3. 如需局域网访问，请先在服务端机器设置登录账号和强密码，再使用页面显示的本机地址访问。

> Lymage 只管理你有权访问和处理的媒体。请遵守所在地法律、平台规则、版权和隐私要求；不要公开分享包含个人隐私或未经授权的内容。

## 数据与隐私

- 数据库、缓存与配置默认保存在 `%USERPROFILE%\.albumvault`。
- 图片识别、索引和预览均在运行 Lymage 的设备上完成。
- Lymage 不提供 115 等网盘的账号登录，也不直接调用其云 API；它只读取用户已经挂载到 Windows 的文件路径。
- 本地删除通常进入 Windows 回收站；明确识别的 CloudDrive 挂载路径可直接删除，并由存储提供方处理其回收站策略。
- 局域网传输目前是本地 HTTP。请只在可信网络使用，不要直接暴露到公网。

## 开发运行

要求 Node.js 22 LTS、Corepack 与 pnpm 8.11.0：

```powershell
corepack enable
pnpm install --frozen-lockfile
pnpm dev:up
```

开发页面默认位于 `http://localhost:5173`，API 默认位于 `http://localhost:3000`。Windows 也可双击 `dev.cmd` 启动，使用 `restart-dev.cmd` 重启、`stop-dev.cmd` 停止。日志与 PID 状态保存在 `.tmp/dev/`。

常用质量检查：

```powershell
pnpm typecheck
pnpm lint
pnpm test
pnpm openapi:check
pnpm build
```

生成 Windows x64 安装包需要 Visual Studio 2022 C++ Build Tools、CMake 和 NSIS：

```powershell
pnpm dist:win
```

输出文件位于 `release/`。构建脚本会校验 Node.js 和 FFmpeg 归档的 SHA-256，并拒绝打包启用了 GPL 或 nonfree 组件的 FFmpeg。

## 授权说明

Lymage 自有代码采用 [PolyForm Noncommercial 1.0.0](LICENSE) 授权：

- ✅ 个人学习、研究、自用和非商业修改；
- ✅ 在保留许可证和版权声明的前提下进行非商业分发；
- ❌ 公司内部使用、收费分发、广告或订阅变现、商业托管、预装销售；
- ❌ 未经许可使用 Lymage 名称、艺术字标或近似品牌发布修改版。

商业用途请参阅 [商业授权](COMMERCIAL-LICENSE.md)，品牌规则见 [TRADEMARKS.md]。第三方组件仍适用各自许可证，详见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES.md)。

当前 v1 暂不接受未经邀请的代码贡献；Bug 和建议仍然欢迎。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

## 当前限制

- 仅正式支持 Windows 10/11 x64。
- 扫描由用户主动触发，尚未提供文件系统实时监听与计划任务。
- CloudDrive 等存储必须先挂载为服务端 Windows 可访问的路径。
- 局域网访问适合可信网络，尚未内置 HTTPS 与互联网暴露方案。
- 项目仍处于早期正式版本阶段，请先备份重要媒体和应用数据。

---

## English

**Lymage turns photo sets, images, and videos scattered across local and mounted storage into a private library that respects your real folder structure.**

Lymage is local-first and lightweight: indexing, face-aware covers, thumbnails, and media previews run on your Windows machine. A native tray launcher starts the bundled Fastify service and opens the interface in your default browser—without Electron or Chromium.

### Highlights

- Preserves real directory hierarchy without moving or renaming source media.
- Builds face-aware smart covers and reuses deep-folder results for parent folders.
- Offers progressive thumbnails, original-image prefetching, caching, and an immersive viewer.
- Browses photos and videos from local disks or storage already mounted in Windows.
- Requires authentication for other devices on the LAN while keeping loopback use convenient.
- Ships as a lightweight Windows x64 tray application with pinned Node.js and LGPL FFmpeg tools.

### Install

Download `Lymage-Setup-1.0.0-win-x64.exe` from the official GitHub Releases page once v1.0.0 is published. Until the installer is code-signed, verify its SHA-256 against the release notes and download only from this repository.

### Develop

```powershell
corepack enable
pnpm install --frozen-lockfile
pnpm dev:up
```

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm openapi:check`, and `pnpm build` before submitting an issue or preparing a release. Build the Windows package with `pnpm dist:win` after installing Visual Studio C++ Build Tools, CMake, and NSIS.

### License

Lymage-owned code is **source-available for noncommercial use** under the [PolyForm Noncommercial License 1.0.0](LICENSE). Commercial or internal business use, monetized distribution, hosted services, resale, and preinstallation require a separate written [commercial license](COMMERCIAL-LICENSE.md). The source license grants no rights to the Lymage name or wordmark; see [TRADEMARKS.md](TRADEMARKS.md). Third-party components retain their own licenses.

Lymage manages media that you choose. You are responsible for having the right to access and process it and for complying with copyright, privacy, and local law.
