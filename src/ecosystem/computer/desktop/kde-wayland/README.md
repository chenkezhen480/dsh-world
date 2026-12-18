# dsh-kde-wayland

为 `dsh-world` 设计的轻量化 **KDE Plasma 6 + Wayland** 桌面控制助手，采用「独立源码目录 + 统一静态交叉编译二进制目录」封装。

## 目录结构

```text
kde-wayland/
├── README.md
├── src/                                   # 完整零第三方依赖 Go 源码与单元测试
│   ├── go.mod
│   ├── main.go / kwin.go / dbus.go / image.go / input.go / apps.go / main_test.go
└── bin/                                   # 统一存放交叉编译预编译二进制与校验文件
    ├── dsh-kde-wayland-linux-amd64        # linux/amd64 纯静态 ELF（无 libc 依赖，同时兼容 glibc 与 musl）
    ├── dsh-kde-wayland-linux-arm64        # linux/arm64 纯静态 ELF（无 libc 依赖，同时兼容 glibc 与 musl）
    └── SHA256SUMS                         # 预编译产物 SHA-256 清单
```

### 关于 glibc 与 musl 环境兼容

所有预编译二进制均使用 `CGO_ENABLED=0`（纯 Go 系统调用，不链接任何 `libc.so` / `ld-linux` / `ld-musl`，无 `PT_INTERP` 与 `DT_NEEDED` 动态依赖）编译：

- **同一份静态 ELF 直接覆盖 `glibc` 发行版**（Arch / Ubuntu / Debian / Fedora / openSUSE / RHEL 等，无 glibc 版本下限问题）**与 `musl` 发行版**（Alpine / Void-musl / Chimera / Gentoo-musl 等）。
- 随包同时提供 **`linux/amd64`** 与 **`linux/arm64`** 两个架构产物（其中 `amd64` 已在 KDE Plasma 6 + Wayland 实机完成端到端验收；`arm64` 通过 64 位 Linux 内核 `uinput` ABI 尺寸校验与交叉编译验收）。

## 工作模式与边界（请先了解）

- **窗口聚焦模式（非静默后台）**：Wayland 合成器默认隔离各窗口输入。本助手在截图或发送键鼠操作前会通过 KWin 激活并轮询确认目标窗口处于聚焦状态，操作过程会移动系统光标并切换焦点；本轻量助手不提供 Windows 版的悬浮提示条与双按 Esc 急停（随时可在 `dsh-world` 控制台关闭「我用电脑」或停止会话）。
- **已验证支持范围**：**KDE Plasma 6 + Wayland**（`amd64` 已实机端到端验证，`arm64` 已交叉编译验证）。Plasma 5 尚未做实机验收；混合 DPI 多显示器（不同显示器设置不同缩放比例）会被主动拒绝，避免坐标偏移，请统一缩放比例后使用。
- **剪贴板说明**：中文与任意 Unicode 文本通过 KDE Klipper（`org.kde.klipper`）+ `Ctrl+V`（终端窗口自动 `Ctrl+Shift+V`）输入。粘贴后会检查剪贴板是否仍为本次临时文本，确认未被用户改写后才恢复原纯文本内容（无法保留图片/文件等富媒体剪贴板）；若 Klipper 不可用则先整段校验后降级为直接 ASCII 键码输入。

## 工作原理

- **窗口发现、几何与聚焦**：通过会话 D-Bus（`org.kde.KWin /Scripting`）执行极简 KWin 脚本，获取 Wayland 窗口的 `internalId`、`pid`、`resourceClass`、`caption`、`minimized`、`clientGeometry` 及多显示器逻辑边界，并在操作前轮询确认窗口已实际获得焦点。
- **静音截图与图像处理**：调用 KDE 自带 `spectacle -b -n -f`（带 15 秒超时）无弹窗截取屏幕，按窗口可见交集与虚拟桌面原点直接裁剪（避免对整屏做多余整图拷贝），内置双线性缩放、红圈/红线标注、16×16 灰度指纹及录像网格拼图（`sheet`）。
- **键鼠输入**：使用 `/dev/uinput` 创建虚拟绝对定位指针（`EV_ABS` + `INPUT_PROP_DIRECT`）与虚拟键盘，按虚拟桌面原点归一化映射像素，并跟踪所有已按下按键/鼠标键确保异常时逆序释放。
- **协议兼容**：与 `win32.ps1` 使用一致的 stdin/stdout JSON-line 协议，接入 `dsh-world` 的 `desktop` 工具。

## 运行要求

- **KDE Plasma 6 + Wayland** 会话（`XDG_SESSION_TYPE=wayland` 且桌面为 KDE/Plasma）
- `spectacle`（KDE Plasma 默认自带）
- `/dev/uinput` 可写权限（不同发行版默认策略不同；若 `--probe` 显示 `uinputWritable: false`，可加载 `uinput` 内核模块、配置对应 udev 规则或将当前用户加入 `input` 组后重新登录）

## 独立自检（只读，不动键鼠和窗口）

```bash
./bin/dsh-kde-wayland-linux-amd64 --probe
```

## 自行重新编译 / 交叉编译（零第三方依赖）

```bash
cd src/ecosystem/computer/desktop/kde-wayland/src
# 本机测试
go test -v ./...
# 静态编译 amd64 & arm64（同时兼容 glibc 与 musl）
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o ../bin/dsh-kde-wayland-linux-amd64 .
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o ../bin/dsh-kde-wayland-linux-arm64 .
(cd ../bin && sha256sum dsh-kde-wayland-linux-amd64 dsh-kde-wayland-linux-arm64 > SHA256SUMS)
```
