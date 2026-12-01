# 截图运行组件

随插件提供 ScreenTool 的 Windows x64、macOS ARM64 客户端与独立 helper。两端 helper 均应用入口显隐补丁后重建，但源码基线与补丁集各自独立：Windows 使用 `patches/` 下的补丁和 `upstream-files.json`；macOS 使用 [`patches/macos/`](patches/macos/upstream-files.json) 下基于厂商 test 分支 `e379887`（helper 1.3.0）的补丁集，依次为[编译兼容](patches/macos/mac-clang-compat.patch)、[入口显隐](patches/macos/hide-cloud-actions.patch)、[权限前检](patches/macos/mac-permissions.patch)、[蒙层交互](patches/macos/mac-ui-focus.patch)和[取色面板](patches/macos/mac-color-panel.patch)。来源与文件 SHA-256 见 [SOURCE.json](SOURCE.json)。

- Windows：使用 Qt 5.15.2 重建 helper，保留原包的 Qt、图像格式、TLS、滚动截图与 VC 运行依赖；客户端 `screentool.dll` 来自同套 Electron 示例的 `lib/`。
- macOS：使用 Qt 6.2.4 重建 ARM64 helper，复用原包客户端、框架、PixPin 和 `Info.plist`，以原 Team `F3TYM6YPF7` 的 Developer ID 签名并通过 `codesign --verify --deep --strict`。本次未执行 Apple 公证。交付包要求 macOS 26.0+，该最低版本来自保留的客户端库。
- macOS 当前随包的 `screentool-macos-1.2.2.zip` 仍是 2026-11-20 的签名产物（源码基线 `305500c`，补丁见 `SOURCE.json` 的 `derivedMacos`）；`patches/macos/` 的补丁集尚未产出 Developer ID 签名归档，`SOURCE.json` 未记录。
- macOS 权限检查或截图前通过系统 `ditto` 将 `screentool-macos-1.2.2.zip` 解压到按压缩包 SHA-256 区分的用户缓存，保留签名、软链接与执行权限；新包使用新的缓存目录。
- 截图在独立进程执行，插件通过隔离的 Node worker 调用客户端库。停用插件时关闭 helper 及贴图，并等待原生回调线程退出。
- 选区、标注、复制、保存、贴图及滚动截图由 helper 提供。OCR、图像翻译与 Word 云转换未接入；界面效果与完整操作由用户人工验收。

## 两端入口隐藏机制

截图 worker 每次连接 helper 后先通过 `sct_set_config` 下发 `ocr_visible: false`、`trans_enabled: false`，配置成功后再发起截图。两端使用相同补丁：

- `trans_enabled: false` 使 Qt 工具条隐藏图片翻译按钮。
- `ocr_visible: false` 隐藏普通 OCR，并在每次滚动截图开始前移除自定义 OCR 动作；该动作原本用于启动 Word 导出。`onConvertImage` 同时检查此开关，阻止旧动作启动转换。
- 工具条宽度随隐藏按钮收缩；滚动截图按钮、PixPin 拼接以及复制、保存、贴图操作保留。

## macOS 权限前检

安装后的首次启用和服务重连会查询权限，在“声云设备”中显示持久引导；检查本身不申请系统权限、不创建截图蒙层。各组件所需权限与人工操作见[用户指南](../../README.zh.md#macos-首次授权)。

- helper 宣告 `permission_preflight` 能力，通过 `sct_query_state` 返回屏幕录制、辅助功能和组件路径。只有用户点击授权按钮后，宿主才以 `sct_set_config` 的 `permission_request` 字段请求 `screen` 或 `accessibility`，由 screenhelper 调用系统接口；请求受理不等于已授权。
- 宿主在发送截图命令前检查屏幕录制权限；原生进程也在创建选区、抓屏和显示蒙层前再次检查。缺权限时回报状态并结束截图会话，不显示蒙层，也避免触发客户端会话启动看门狗。
- 普通截图和手动滚动不要求辅助功能。重新检查时，仅在无活动截图或贴图的情况下重启截图 helper，以重新读取系统权限；不打断已有截图和贴图。

## macOS 取色面板

蒙层位于 Dock 之上的窗口层级，后台型 helper 的系统面板在该层级下不会前置显示。点击工具条取色按钮时，对齐 helper 自身保存面板的做法：取色期间临时把蒙层降到普通层级，并临时切换为常规应用后激活；关闭面板后还原层级和应用类型。贴图编辑时工具条是独立窗口，只切换应用类型。

## 重建

- Windows：`node scripts/native/build-screenshot.mjs --source <ScreenTool源码目录>`，源码版本以 `patches/upstream-files.json` 为准。
- macOS：`node scripts/native/build-screenshot-macos.mjs --source <ScreenTool源码目录>`；源码须为 `patches/macos/upstream-files.json` 记录的提交，需要 Qt 6.2.4、构建工具及原 Team 的有效签名身份。

脚本在插件 `work/` 中应用补丁、编译并运行原生离屏回归。macOS 脚本依次应用 `patches/macos/` 下的补丁，使用 `ditto` 复用并重新归档原 bundle，严格验签后生成新 ZIP 和构建回执；正式随包文件与来源记录由交付流程核对后更新。离屏回归与签名校验不代替首次授权、弹窗层级和完整截图操作的人工验收。

这些供应商二进制及 Qt、OpenSSL、Microsoft VC Runtime、PixPinScrollCapture 等依赖保留各自许可，不适用仓库代码的 MIT 许可。原压缩包未提供单独的组件许可文件；公开再分发所需的完整声明与授权材料待供应商补齐。
