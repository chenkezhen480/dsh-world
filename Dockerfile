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
ARG NODE_IMAGE=node:24.22.1-bookworm-slim

# ---- 安装依赖：只在这一层拷 manifest，改代码不必重装 ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# 安装脚本一律禁用：依赖里不该有需要在构建时跑脚本的东西，
# 允许它们等于给第三方代码在构建机上执行的机会（CI 也是 --ignore-scripts）。
ENV NPM_CONFIG_IGNORE_SCRIPTS=true \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
# package-lock.json 一起拷：用 ci 才能装出和 CI 完全相同的那棵依赖树。
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- 验证与打包 ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NPM_CONFIG_IGNORE_SCRIPTS=true \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    CI=true
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY . .
# 三步串起来跑：任何一步失败，镜像就构建失败——这样「构建通过」等于「检查通过」。
# --test-concurrency=2 跟 CI 一致：容器里 CPU 配额小，默认并发会把慢用例挤成超时。
RUN npm run typecheck \
 && npm test -- --test-concurrency=2 \
 && npm run build
# 打包也用 --ignore-scripts，和发布流程一致。
RUN mkdir -p /out && npm pack --ignore-scripts --pack-destination /out

# ---- 默认镜像：给人用的那一层 ----
FROM ${NODE_IMAGE} AS final
WORKDIR /app
ENV NPM_CONFIG_IGNORE_SCRIPTS=true \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
# 带 node_modules 和编译产物，进来就能直接跑任一脚本。
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/lib ./lib
COPY --from=build /app/src ./src
COPY --from=build /app/tests ./tests
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/packages ./packages
# 一个一个拷，不写多源多目标：那种写法要求目标以 / 结尾，写错就是构建期的错，
# 而且报错只说 COPY 失败，看不出是哪一项。
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/package-lock.json ./package-lock.json
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/tsconfig.build.json ./tsconfig.build.json
COPY --from=build /out /out
# 不以 root 跑：容器里默认就是普通用户。
# /out 是挂载点，构建产物已经在那儿，普通用户能读；要覆盖它会由 -v 挂载决定权限。
USER node
# 默认跑测试；产物在 /out。
CMD ["npm", "test", "--", "--test-concurrency=2"]
