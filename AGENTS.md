# NextDoc4j 仓库协作规范

NextDoc4j 基于 SpringDoc 和 OpenAPI 3，为 Spring Boot 3.5.x 与 4.x 应用提供文档工作台、在线调试和网关文档聚合。本文件适用于整个仓库，用户当轮的明确指令优先。

## 开工前必须确认

- [ ] 确认工作区、现有改动与本次范围。未经用户明确授权，禁止执行 `git commit`、`git push`，以及新建、切换或删除分支。
- [ ] 核对相关工具链。Java 使用 JDK 17+、Maven 3.9+。产品 UI 和 `release/` 的 `package.json` 要求 Node.js 20.10+、pnpm 9.12+，并指定 pnpm 10.12.4。官网 README 要求 Node.js 20.10+、pnpm 9+，同时核对 `nextdoc4j-doc/pnpm-lock.yaml`，其中 Vite 7.3.0 的 Node.js 引擎要求为 `^20.19.0 || >=22.12.0`。验证薄 BOM 时还需 `python3`。
- [ ] 按分流表先读模块 README、构建配置、调用链与现有测试。版本、路径、命令和行为以当前 POM、锁文件、脚本与代码为准。证据不足且会影响范围或公开契约时，先向用户确认。

## 仓库地图

| 路径 | 职责 |
| --- | --- |
| `pom.xml` | 开发与 CI 聚合入口，包含 `nextdoc4j/`、`nextdoc4j-tests/`、`nextdoc4j-demo/`。 |
| `nextdoc4j/pom.xml`、`nextdoc4j/.style/` | 产品 Maven 聚合与发布入口，管理仓库内编译基线、Java 格式和许可证头。 |
| `nextdoc4j/nextdoc4j-bom/` | 对外的独立薄 BOM，仅管理 `top.nextdoc4j` 产品模块。 |
| `nextdoc4j/nextdoc4j-core/` | 纯 Java 配置模型、常量、文档路径、JSON 抽象及工具。 |
| `nextdoc4j/nextdoc4j-common/` | Spring MVC 和 WebFlux 共用的资源、过滤器、配置元数据与文档扩展。 |
| `nextdoc4j/nextdoc4j-adapter/` | `nextdoc4j-adapter-jackson2`、`nextdoc4j-adapter-jackson3` 实现 JSON 抽象。 |
| `nextdoc4j/nextdoc4j-plugin/` | `nextdoc4j-plugin-enum` 生成枚举元数据，`nextdoc4j-plugin-gateway` 处理路由聚合与 OpenAPI 改写。 |
| `nextdoc4j/nextdoc4j-plugin/nextdoc4j-plugin-security/` | `nextdoc4j-plugin-security-core` 提供中立安全模型和扩展接口，`nextdoc4j-plugin-security-schemes` 处理安全方案，`nextdoc4j-plugin-security-satoken` 适配 Sa-Token。 |
| `nextdoc4j/nextdoc4j-starter/` | `nextdoc4j-spring-boot-starter` 为单体入口，`nextdoc4j-gateway-spring-boot-starter` 装配网关能力。 |
| `nextdoc4j/nextdoc4j-ui/src/main/resources/` | 后端静态资源打包输入。`doc.html` 与 `nextdoc/` 由脚本生成并受 Git 跟踪，禁止手改。`doclogin.html` 是单独维护的文档登录模板。 |
| `nextdoc4j-ui/` | React 产品 UI 源码与测试，也是后端 UI 同步的源头。 |
| `nextdoc4j-doc/` | Next.js 和 Fumadocs 官网，静态导出到 `out/`。 |
| `nextdoc4j-tests/` | 集中维护 Java 单元测试与跨模块契约测试。 |
| `nextdoc4j-demo/` | Boot 3 / 4 单体、网关及下游服务示例。 |
| `release/` | UI 构建同步、开发联调、打包预览、矩阵验证及 Maven 发布脚本。 |
| `static/readme/`、`.github/` | 根 README 图片及 GitHub Issue、Pull Request 模板。 |

`target/`、`.flattened-pom.xml`、`node_modules/`、`dist/`、`coverage/`、官网 `.next/` 和 `out/` 均为本机产物，禁止手改或提交。日志、个人 `.env` 和 IDE 配置按 `.gitignore` 处理。

## 常用命令

以下命令从仓库根目录执行。

`build-ui`、`build:backend`、启用 UI 构建的 `test-preview` 和 `test-matrix`，以及 `publish` 的默认检查都会同步后端资源。同步会先递归删除 `nextdoc4j/nextdoc4j-ui/src/main/resources/` 下的整个 `nextdoc/`，再复制资源并覆盖同级的 `doc.html`。运行同步命令前，检查这两处的未提交改动和未跟踪文件（含被 Git 忽略的文件）。发现可能被删除或覆盖的内容时，先保护这些内容或征得用户同意。

| 命令 | 作用 |
| --- | --- |
| `mvn test` | 在同一个 Maven reactor 编译后端与 Demo，运行集中测试。 |
| `mvn -f nextdoc4j/pom.xml clean package -DskipTests` | 只打包后端产品模块，跳过测试。 |
| `mvn -f nextdoc4j/pom.xml -pl nextdoc4j-bom verify` | 按 BOM POM 的 `verify` 绑定检查扁平 POM 的依赖管理边界。 |
| `pnpm --dir nextdoc4j-ui run dev` | 启动产品 UI，Vite 默认端口为 `5777`。 |
| `pnpm --dir nextdoc4j-ui run check` | 依次运行 TypeScript、ESLint、Vitest、Prettier 检查。 |
| `pnpm --dir nextdoc4j-doc dev` | 启动官网开发服务。 |
| `pnpm --dir nextdoc4j-doc type-check`、`pnpm --dir nextdoc4j-doc build` | 检查官网类型并验证静态导出。 |
| `pnpm --dir release run build-ui` | 构建产品 UI 并同步后端静态资源。 |
| `pnpm --dir release run test-dev -- --profile=sb4-single-webflux` | 启动 Vite 与指定 Demo 的开发联调。 |
| `pnpm --dir release run test-preview -- --keep-alive=false` | `--build-ui` 优先于环境变量 `NEXTDOC4J_PREVIEW_BUILD_UI`，两者均未设置时默认先构建并同步 UI。打包启动所选 Demo，校验文档页、OpenAPI 和静态资源后退出。仅验证现有资源时加 `--build-ui=false`。 |
| `pnpm --dir release run test-matrix` | 批量跑打包预览，可用 `--profiles` 选取受影响场景。 |
| `pnpm --dir release run publish` | 运行发布前检查并向 Maven Central 上传制品，仅在用户明确授权发布后执行。 |

## 任务分流表

| 任务类型 | 先读 | 必跑验证 |
| --- | --- | --- |
| 仅后端 | `nextdoc4j/README.md`、产品与目标模块 POM、调用方及 `nextdoc4j-tests/README.md` | `mvn test`。改 BOM 或其构建时加跑表中的 BOM `verify`。 |
| 仅产品 UI | `nextdoc4j-ui/README.md`、`nextdoc4j-ui/src/features/README.md`、`nextdoc4j-ui/tests/README.md` 和现有实现 | UI `check`。界面改动打开开发页检查受影响交互。需要将新资源随 JAR 交付时走同步分流。 |
| 仅官网文档 | `nextdoc4j-doc/README.md`、目标 MDX、同目录的 `meta.json`（如有） | 官网 `type-check` 和 `build`。改页面、导航或样式时检查相关链接和显示。 |
| 跨端扩展与资源同步 | 后端生产类或配置、`nextdoc4j-ui/src/types/openapi.ts`、读取方、`nextdoc4j-ui/scripts/sync-backend-resources.mjs` | 按改动运行 `mvn test` 与 UI `check`。改同步流程或交付新资源时，按同步前检查要求运行 `build-ui`，再用 `test-preview` 加 `--build-ui=false --keep-alive=false` 验证资源并自动退出。改公开契约时用受影响的 Demo 验证实际输出和 UI 行为。 |
| Demo 与测试 | `nextdoc4j-demo/README.md`、`nextdoc4j-tests/README.md`、目标 POM 与 `release/test/demo-profiles.mjs` | `mvn test`。改 Demo 启动、路由或接入配置时，加跑对应 Profile 的 `test-preview`。 |
| 发布与脚本 | `release/README.md`、`release/package.json`、`release/.env.example`、实际脚本与相关 POM | 运行受影响的本地入口。涉及打包或兼容性时跑对应 `test-preview` 或 `test-matrix`。核对发布阶段及参数，发布须另有明确授权。 |

## 工作原则

1. 用中文结论先行，给出相关文件、实际行为和验证证据。
2. 动手前列最小文件清单，核对调用方、配置、导出、测试和公开文档，覆盖受影响的正常入口。
3. 无明确写入意图时，不得创建或修改文件。只读审查与排查不得运行会改写 Git 跟踪文件的命令，包括 `build-ui`、启用 UI 构建的 `test-preview` 和 `test-matrix`，以及经 `nextdoc4j-doc/next.config.mjs` 自动同步 `changelog.mdx` 的官网 `dev`、`build` 和 `type-check`。只修改任务相关文件，格式化限于本次改动。安装或新增依赖须在任务授权范围内，安装方式按模块 README。
4. 凭据使用本地配置或环境变量。配置、日志、截图和汇报都要脱敏。安全问题按 [SECURITY.md](SECURITY.md) 私下报告。
5. 做最小完整改动。先复用同模块既有实现，再用标准库、平台能力或已安装依赖。用最小回归用例覆盖新增行为和具体边界。
6. 只在用户输入、配置、文件、网络和外部进程等信任边界校验。内部遵守已有类型和调用契约，保留安全、权限与防数据丢失处理，让失败沿现有错误链路反馈。
7. 每个包装、兼容分支、重试或兜底都须对应已确认的调用需求或失败场景。删去重复逻辑，避免为假设需求扩展模块或配置。
8. 汇报执行过的命令、结果和未验证项。只有实际验证通过才能标为通过。

## 后端约定

- Java 源码位于产品模块的 `src/main/java`，包根为 `top.nextdoc4j`。Starter 装配 `common`、所需插件与适配器，基础层不得回依赖 Starter。`core` 与安全 `core` 保持纯 Java。Spring Web 公共能力放 `common`（`top.nextdoc4j.spring.common`），插件专属逻辑留在各自模块。网关共用路由解析和 JSON 改写放插件，MVC / WebFlux 的请求适配放网关 Starter。
- Boot 3.5.x 搭配 SpringDoc 2.x、Jackson 2（`com.fasterxml.jackson`），Boot 4.x 搭配 SpringDoc 3.x、Jackson 3（`tools.jackson`）。两代共用单体、网关 Starter 坐标。产品编译基线取 `nextdoc4j/pom.xml`，运行组合取 Demo 的 `nextdoc4j-demo-bom-sb3` 和 `nextdoc4j-demo-bom-sb4`。
- 宿主管理 Boot、Cloud、SpringDoc 及对应的 Web 依赖，按所用 Web 栈引入 SpringDoc UI，网关另引入对应 Gateway Server。维护既有 `provided` / `optional` 边界。网关插件的 `reactor-core` 需要传递给纯 MVC 宿主，供 `GatewayRouteDocProvider` 的 `Flux` 返回类型使用。
- 网关 Starter 引入两个 JSON 适配模块，Jackson 自身在适配器中是 `provided`。复用 `DocJsonMapper`，由 `DocJsonMapperLoader` 探测宿主 `ObjectMapper`，两代并存时优先 Jackson 3。改 JSON 抽象时同步两个实现及其回归测试。
- 基础配置绑定沿用 `NextDoc4jProperties`、`NextDoc4jPropertiesMetadata` 与 `NextDoc4jPropertiesConfiguration`。`nextdoc4j.enabled` 默认 `false`。基础属性始终绑定，禁用和生产模式的过滤器也要读取自定义 `nextdoc4j.doc-path`。该属性控制单段 UI 入口，默认 `/doc.html`，启动时复用 `NextDoc4jDocPathSupport` 校验。`nextdoc4j.gateway.doc-path` 控制下游文档后缀，默认 `/v3/api-docs`。
- 自动配置沿用 `@AutoConfiguration` 与各模块的 `META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports`。保留 Servlet / Reactive、类路径、开关及宿主 Bean 覆盖条件。枚举和安全插件分别按 `nextdoc4j.plugin.enum.enabled`、`nextdoc4j.plugin.security.enabled` 装配。Sa-Token 注解解析依赖 MVC 的 `RequestMappingHandlerMapping`。
- OpenAPI 扩展键复用 `NextDoc4jOpenApiExtensionConstants`，保持字段命名、挂载层级与既有可选语义。优先用标准 OpenAPI 字段描述类型、枚举和鉴权。安全改写保留显式 `security: []` 的匿名语义及已有非空要求，并验证配置中的匿名路径覆盖规则。
- 格式按 `.editorconfig` 与 `nextdoc4j/.style/`。Java 使用 UTF-8、LF、4 空格缩进，保留 Apache 许可证头。Spotless 在产品 POM 的 `pluginManagement` 中配置 P3C Eclipse 格式、许可证头和移除未使用导入。`flatten-maven-plugin` 在 `process-resources` 解析 `${revision}`，在 `clean` 清理生成 POM。对外 BOM 保持独立，新增产品坐标时核对产品 POM 与薄 BOM 的 `dependencyManagement`。
- `nextdoc4j/` 下的产品模块禁止新增 `src/test/java` 测试源码。Java 测试统一放 `nextdoc4j-tests/src/test/java/top/nextdoc4j/`，包名对应生产代码，用 JUnit Jupiter 与 Surefire 运行。夹具可复用且可重复运行。`nextdoc4j-bom` 继续在 `verify` 阶段用 `assert_thin_bom.py` 检查发布契约。

## 前端 UI 约定

- 产品 UI 使用 React 19、TypeScript、Vite 和 Tailwind CSS 3。`nextdoc4j-ui/src/main.tsx` 启动应用，`src/app.tsx` 负责文档加载、Hash 导航与页面装配。功能及状态放 `src/features/` 的归属目录，跨功能控件复用 `src/components/`，基础库放 `src/lib/`，契约类型放 `src/types/`，通用纯工具放 `src/utils/`。
- 样式沿用 `src/styles.css`、`src/styles/` 及对应功能的现有规则。正文复用 Inter、思源黑体和系统无衬线字体，等宽字体用于代码。产品 UI 自有文案默认中文，同一界面保持单一语言。统一术语，使用中文标点，中英文之间及数字与单位之间留空格。品牌、HTTP 方法、API 和字段名保留原样。宿主 OpenAPI 文档的接口与模型描述按原样呈现。
- 字号要求仅适用于本次新增或修改的界面范围。正文至少 16 px，辅助文字至少 14 px，标签、说明和占位文字至少 12 px，移动端输入至少 16 px。一个界面最多四档字号，用字重、颜色和间距体现层级。禁止用 `text-[10px]`、`text-[11px]` 或小于 12 px 的字号承载可见文字。保留键盘操作、焦点反馈及可访问名称。
- 测试放 `nextdoc4j-ui/tests/`，匹配 `*.test.ts` 或 `*.test.tsx`。复用 `tests/fixtures`，默认 Node 环境，DOM 类测试沿用文件级 `@vitest-environment jsdom`。`typecheck` 同时检查测试，ESLint 沿用 `eslint.config.mjs` 的 TypeScript 和 React Hooks 规则，合并验证跑 UI `check`。
- `build-ui` 调用 `build:backend`，依次跑 ESLint、TypeScript、Vite 构建和资源同步。同步脚本从 `dist/` 复制 `assets`、`fonts`、`licenses`，用 `dist/index.html` 生成 `doc.html` 并将引用改为 `./nextdoc/assets/`。Maven 将资源打进 `META-INF/resources/`。发布范围包含新 UI 时，审查并随源码交付必要的同步差异，保留字体与许可证。

## 跨端契约与同步清单

| 变更 | 核对项 |
| --- | --- |
| 文档级扩展 | `x-nextdoc4j` 放版本、品牌和 Markdown。核对 `NextDoc4jExtensionOpenApiCustomizer`、`NextDoc4jExtensionResolver`、UI 类型与品牌、Markdown、版本读取方。 |
| 插件扩展 | `x-nextdoc4j-enum` 挂在 Schema，保留标准 `enum` 候选值。`x-nextdoc4j-security` 挂在 Operation，补充权限、角色和忽略认证元数据。核对后端生成、前端显示、调试或导出等受影响路径，覆盖扩展缺失与显式匿名场景。 |
| 网关契约 | `x-nextdoc4j-aggregation` 位于网关 OpenAPI 根，服务列表来自 Swagger Config 的 `urls`。UI 还兼容读取 Swagger Config 的 `x-nextdoc4j-gateway.globalSecuritySchemes`。改路径或改写逻辑时，核对下游文档、可选 Swagger Config、分组 URL、`servers` 和安全要求。 |
| 公共配置或接入变更 | 同步配置绑定、默认值、开关、相应 README 或官网示例及 Demo 配置。涉及 Web 栈、Boot 或 Jackson 兼容性时，选择相应组合验证。 |
| UI 或资源变更 | 核对相对路径、文档入口和宿主上下文路径。交付后端资源时用 `build-ui` 重新生成，检查 `doc.html` 和静态文件在打包预览中的实际请求。 |

## 官网文档、Demo 与发布脚本

- 官网使用 Next.js、Fumadocs 与 MDX，页面放 `nextdoc4j-doc/content/docs/`，用相应的 `meta.json` 管理分组和顺序，图片放 `nextdoc4j-doc/public/images/`。更新日志只编辑根 `CHANGELOG.md`，通过 `pnpm --dir nextdoc4j-doc changelog:sync` 同步受跟踪的 `nextdoc4j-doc/content/docs/more/changelog.mdx`。官网 `dev`、`build`、`type-check` 加载配置时也会同步。团队缓存由 `team:update` 按配置和缓存状态生成，部署官网使用 `nextdoc4j-doc/out/`。
- Demo 在 `nextdoc4j-demo-core` 与 `nextdoc4j-demo-api` 复用模型和业务接口，运行模块按 Boot 3 / 4 隔离。`release/test/demo-profiles.mjs` 定义两代 Boot、单体与网关、MVC 与 WebFlux 的八种组合。网关与下游服务的 Nacos 配置按 `NEXTDOC4J_SB3`、`NEXTDOC4J_SB4` 分组。联调前核对相应服务、端口及 Nacos 环境，保留两代隔离。
- 发布脚本的本机配置用 `release/.env.example` 作模板，进程环境变量优先于 `release/.env`。`test-dev` 默认尝试复用已有 Demo，`--existing` 只复用，`--jar` 强制打包启动。预览和矩阵复用现有后端资源时使用 `--build-ui=false`，避免重建同步产物。
- Maven 发布只针对 `nextdoc4j/pom.xml` 的产品工程。`publish` 默认跑 UI 检查、资源构建、根 `mvn test` 和打包预览，之后执行 `clean deploy -Prelease`。发布保持默认检查，签名及 Central 凭据由维护者提供。`--settings` 或 `NEXTDOC4J_MAVEN_SETTINGS` 传给最终部署阶段。产品 POM 设置 `autoPublish=false`，平台确认发布需另有授权。

## 注释与提交

- 注释解释非显然约束，例如依赖作用域、自动装配顺序、路径和协议兼容。公开接口文档写清调用约束，省去复述实现的注释。
- 获得 Git 操作授权后，按 `CONTRIBUTING.md` 从 `master` 使用短期分支，向 `master` 提交 Pull Request，禁止直推 `master`。提交沿用 `类型(范围): 中文摘要`，例如 `fix(ui): 修复概览页 HTTP 方法与统计数字对齐`。类型参考 `feat`、`fix`、`docs`、`refactor`、`test`、`build`、`chore`，性能优化沿用历史中的 `perf`。禁止添加 `Co-Authored-By`。
- Pull Request 说明触发场景、最终行为、影响模块和实际验证结果。UI 变更附截图或录屏，公开契约变更说明兼容影响。
