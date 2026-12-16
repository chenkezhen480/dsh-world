# 手机形象组件源码

本目录供审查与手工重建。聊天页使用 `../../web/companion-kit.js` 中已打包的浏览器代码，不会在安装、启动或加载页面时安装依赖或请求 CDN。目录本身不在插件的 npm 文件清单内。

## 在独立目录中重建

把本目录的源码复制到空目录，使用 Node 24，在该目录执行下列命令。只在需要重建时准备这些工具，不在仓库根目录安装。

```sh
npm install --no-save --no-package-lock --ignore-scripts esbuild@0.25.10 three@0.180.0 @pixiv/three-vrm@3.4.2 fflate@0.8.2
node build.cjs
```

输出为当前目录的 `companion-kit.js`。更新前请核对间接依赖、体积和 `../../web/companion-licenses.txt`。三个运行库为 MIT 许可。Three.js 及其加载器负责 GLB，@pixiv/three-vrm 处理 VRM，fflate 处理压缩包。esbuild 仅用于打包。普通版不包含 Cubism Core。

本机导入的个人形象不会进入仓库。模型格式识别和按动作名称匹配不保证每个文件都能播放。移动 WebView 的内存、图形支持和原生悬浮能力依赖设备。
