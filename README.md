# 仙尊管理器 1.1.0 · Windows x64

仙尊管理器是面向 AI 视频制作的本地素材管理工具。无需注册或登录，素材管理和预览可离线使用。最小化、最大化和关闭按钮位于窗口右上角，最右侧的 × 关闭当前窗口。

[下载 Windows x64 安装包](https://github.com/wu798998264-crypto/xianzun-manager/releases/download/v1.1.0/XianzunManager-Setup-1.1.0-x64.exe) · [下载公开源码 ZIP](https://github.com/wu798998264-crypto/xianzun-manager/archive/refs/heads/main.zip) · [版本记录](https://github.com/wu798998264-crypto/xianzun-manager/releases)

## 源码使用说明

本仓库公开仙尊管理器 1.1.0 的项目源码，暂未为本项目的原创代码授予开源许可。第三方组件保留各自的许可证和版权声明，详见 [Lucide 许可](src/ui/icons.LICENSE) 和 [FFmpeg 组件说明生成脚本](tools/media-notices.cjs)。

## 安装或更新

首次安装请运行 XianzunManager-Setup-1.1.0-x64.exe。安装包尚未签名，Windows 可能提示发布者未知。1.0.0 用户可在右上角「软件更新」中检查新版本，也可下载同一安装包进行升级。保留原应用标识、用户数据目录和更新渠道。安装、跨版本升级和外部应用接收情况未做实机验证。

## 建库与整理

1. 首次打开是空库。把一个或多个文件夹拖入窗口，或点「添加素材库」选择目录。确认名称、顺序和启用状态后点「保存」。添加目录只建立索引，移除库也会保留磁盘文件。
2. 默认在顶部按素材库、文件夹逐层浏览。每层的「全部」包含其下级素材。点排序旁的布局按钮，可切换到左侧或右侧目录树。支持搜全局、搜当前和目录搜索，可按类型、名称、目录、大小、创建或修改时间筛选排序。
3. 「素材导入」将副本放入选定目录，也可拖入文件，或按 Ctrl + V 粘贴剪贴板文件和图片。重名文件自动添加序号。同名而后缀不同的媒体独立显示。
4. 按 D 收藏或取消收藏，F 在资源管理器定位，F2 重命名。重命名和移到回收站会变更实际文件，清除收藏和使用记录只影响列表。

## 复制、拖出与播放

- 单击卡片画面、名称或复制按钮，切换到目标窗口按 Ctrl + V。也可把卡片拖入接收文件的画布、时间线、文件夹或聊天窗口。拖入剪辑软件时，软件可能会引用原文件，剪辑工程仍在使用时请保留素材位置。
- 文件复制使用 Windows 文件列表，支持解码的图片同时提供 PNG 和位图。对于超过 64 MiB、超过 2100 万像素或无法解码的图片，优先保留文件复制。动图的位图是静态帧，需要保留动态效果时请拖出原文件。接收端须支持文件、图片粘贴或拖放。
- 鼠标停在卡片上，C 或 Ctrl + C 复制素材，Ctrl + Shift + C 复制路径。音频直接在卡片内播放、暂停和拖动进度，切换曲目会暂停上一首。可在偏好设置启用悬停试听。
- 点击视频中央的播放键打开播放器。点图片上的放大按钮可看大图。空格预览当前素材，左右键切换，Esc 退出。右键菜单可用系统应用打开原件。
- 识别 139 种文件扩展名，含 57 种图片、41 种音频和 41 种视频，完整列表见「偏好设置」。部分相机 RAW、受保护音频和专业编码可能仅支持管理、复制和外部打开。兼容预览在本机生成，长视频可能需要等待，复制和拖出始终使用原件。
- Ctrl + F 搜索，Ctrl + 滚轮调整卡片大小，F5 刷新，Ctrl + F5 清缓存并刷新。Alt + K 快速呼出或隐藏管理器。可用图钉让窗口置顶，方便与画布或剪辑软件并排使用。

## 本地数据及发布

素材不随更新上传。库配置、收藏和最近记录保存在用户数据目录的 library.json。缩略图和兼容预览在 thumbnails 目录，可从设置清理。默认启动约 14 秒后、之后每 6 小时检查一次 [GitHub Releases](https://github.com/wu798998264-crypto/xianzun-manager/releases)，自动检查可关闭。下载和重启安装分别需要确认。

## 本地开发与复核

在 Windows x64、Node.js 24 和 .NET Framework 环境下运行 npm.cmd ci 安装依赖，npm.cmd run build:helper 构建剪贴板组件，npm.cmd test 运行离线测试。如需复核界面，可运行 `npm.cmd install --no-save --package-lock=false playwright` 安装可选测试工具，然后用 `node tools/preview.cjs` 启动无头 Chrome 测试。PREVIEW_PLAYWRIGHT 和 PREVIEW_CHROME 可分别指定 Playwright 模块与 Chrome 浏览器路径。测试用素材只在 qa-output 生成，不进入安装包。

npm.cmd run dist 在 release 目录生成 NSIS 安装包和自动更新文件。node tools/audit.cjs 核对应用归档、媒体组件、清单和分块。发布 Windows 更新时需提供同一构建的 exe、exe.blockmap 和 latest.yml。FFmpeg 的许可、版本、来源和构建说明位于安装目录的 resources/media，Lucide 许可随应用归档保存。
