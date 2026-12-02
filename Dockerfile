# dsh-world 的构建与验证镜像。
#
# 这里只管「装上依赖、跑检查、打出 .tgz」，不启动 DSH 本体：
# dsh-world 是 DSH 的插件而不是独立服务，跑起来需要宿主 profile、模型凭据和交互界面，
# 塞进容器里只会得到跑不通的半成品。要装进自己的 DSH，用这个镜像产出的 .tgz。
#
# 用法：
#   docker build -t dsh-world:dev .
#   docker run --rm dsh-world:dev                      # 全套检查（默认就是 npm test）
#   docker run --rm dsh-world:dev npm run typecheck    # 只跑一项
#   docker run --rm -v "$PWD/artifacts:/out" dsh-world:dev   # 取出 .tgz

# 与 CI 保持同一个 Node：CI 用 24.22.1，这里跟着走，免得镜像过了 CI 挂。
# 不用 ARG 参数化基础镜像：多一个变量就多一处可能写错的地方，而换版本时改这一行即可。
FROM node:24.22.1-bookworm-slim

WORKDIR /app

# 安装脚本一律禁用：依赖里不该有需要在构建时跑脚本的东西，
# 允许它们等于给第三方代码在构建机上执行的机会（CI 也是 --ignore-scripts）。
ENV NPM_CONFIG_IGNORE_SCRIPTS=true \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# 先只拷 manifest，改代码时这层缓存还能用。
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# 再拷源码。.dockerignore 里排掉了 node_modules，所以这里不会盖掉刚才装的那份。
COPY . .

# 三步串起来跑：任何一步失败，镜像就构建失败——这样「构建通过」等于「检查通过」。
# --test-concurrency=2 跟 CI 一致：容器里 CPU 配额小，默认并发会把慢用例挤成超时。
RUN npm run typecheck && npm test -- --test-concurrency=2 && npm run build

# 打包。--ignore-scripts 和发布流程一致。
RUN mkdir -p /out && npm pack --ignore-scripts --pack-destination /out

# 不以 root 跑。node 镜像自带 node 用户；/app 是 root 的，只读完全够用，
# 要写东西写到 /out 或挂载点。
USER node

# 默认跑测试；产物在 /out。
CMD ["npm", "test", "--", "--test-concurrency=2"]
