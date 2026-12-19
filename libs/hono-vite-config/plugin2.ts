import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  createRunnableDevEnvironment,
  type RunnableDevEnvironment,
  normalizePath,
  type Plugin,
} from "vite";
import { Eta } from "eta";
import { NewLineKind, Project, SyntaxKind, ts } from "ts-morph";

type Options = {
  hono: {
    external?: readonly string[];
    path: `.${string}.ts`;
    port: number;
  };
  renderer: {
    paths: readonly `.${string}.tsx`[];
  };
};

export default function honoReact2({
  hono: {
    external: honoExternal = [],
    path: honoPath,
    port: businessPort,
  },
  renderer: {
    paths: rendererPaths,
  },
}: Options): Plugin {
  const packageName = (root: string): string => {
    const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      name?: unknown;
    };
    if (typeof name !== "string" || !/^[A-Za-z0-9._~-]+$/.test(name)) {
      throw new Error(`package.json name must be one URL path segment: ${root}`);
    }
    return name;
  };

  if (!Number.isInteger(businessPort) || businessPort < 1 || businessPort > 65_535) {
    throw new Error("hono.port must be an integer from 1 to 65535");
  }
  const cwd = process.cwd();
  const hono = resolve(cwd, honoPath);
  const projects = rendererPaths.map(path => {
    const entry = resolve(cwd, path);
    const directory = dirname(entry);
    const root = [directory, dirname(directory), dirname(dirname(directory))]
      .find(path => existsSync(join(path, "package.json")));
    if (!root) throw new Error(`package.json not found above React entry: ${entry}`);
    return { entry, name: packageName(root), root };
  });
  const names = projects.map(project => project.name);
  if (new Set(names).size !== names.length) {
    throw new Error("React package names must be unique");
  }

  const preparePublic = (development: boolean) => {
    const publicRoot = resolve(
      cwd, "node_modules/.vite/hono-vite-config", development ? "development" : "production", "public",
    );
    rmSync(publicRoot, { recursive: true, force: true });
    let hasPublic = false;
    for (const project of projects) {
      const source = join(project.root, "public");
      if (!existsSync(source) || !statSync(source).isDirectory()) continue;
      const target = join(publicRoot, project.name);
      if (development) {
        mkdirSync(publicRoot, { recursive: true });
        symlinkSync(source, target, "junction");
      } else {
        cpSync(source, target, { recursive: true });
      }
      hasPublic = true;
    }
    return hasPublic ? publicRoot : undefined;
  };

  const template = new Project({
    skipFileDependencyResolution: true,
    manipulationSettings: { newLineKind: NewLineKind.CarriageReturnLineFeed },
  }).addSourceFileAtPath(fileURLToPath(new URL("./hono.ts", import.meta.url)));
  const host = template.getVariableDeclarationOrThrow("host")
    .getInitializerIfKindOrThrow(SyntaxKind.StringLiteral).getLiteralValue();
  let port = businessPort;
  const runtimePath = join(dirname(hono), "declare", "hono.ts");
  const htmlTemplate = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const eta = new Eta();
  const pages = new Map<string, string>();
  const honoEntry = normalizePath(hono);
  return {
    name: "honoreact2",
    enforce: "pre",
    async config(config, { command }) {
      const development = command === "serve";
      if (development) {
        const probe = createServer().listen(0, host);
        await once(probe, "listening");
        port = (probe.address() as AddressInfo).port;
        await new Promise<void>(resolve => probe.close(() => resolve()));
      }
      const publicDir = preparePublic(development);
      // HTML 入口只存在于内存中，Vite 按它相对项目根目录的路径输出页面。
      const input = Object.fromEntries(projects.map(({ name, entry }) => {
        const id = normalizePath(resolve(config.root ?? cwd, name, "index.html"));
        const src = development
          ? `/@fs/${normalizePath(entry)}`
          : `./${normalizePath(relative(dirname(id), entry))}`;
        pages.set(id, eta.renderString(htmlTemplate, { title: name, entry: src, projects: names }));
        return [name, id];
      }));
      if (development) {
        return {
          publicDir,
          appType: "mpa",
          environments: {
            client: { consumer: "client" },
            ssr: {
              consumer: "server",
              dev: {
                createEnvironment: (name, config) => (
                  createRunnableDevEnvironment(name, config)
                ),
              },
              resolve: {
                external: [...honoExternal],
                noExternal: ["hono-vite-config"],
              },
            },
          },
          server: {
            fs: { allow: [cwd, ...projects.map(({ root }) => root)] },
            host,
            port: businessPort,
            proxy: {
              "^/(?!\\?|@|node_modules/|__vite_ping|__open-in-editor)": {
                target: `http://${host}:${port}`,
                ws: true,
                // React 项目下的页面和资源由 Vite 处理，升级请求仍走 Hono。
                bypass(request, response) {
                  if (!response || (request.method !== "GET" && request.method !== "HEAD")) return;
                  if (names.includes(request.url!.split(/[/?]/, 2)[1])) return request.url;
                },
              },
            },
            strictPort: true,
          },
        };
      }

      const serverName = packageName(cwd);
      return {
        publicDir,
        builder: {
          async buildApp(builder) {
            if (projects.length > 0) await builder.build(builder.environments.client);
            await builder.build(builder.environments.ssr);
          },
        },
        environments: {
          ...(projects.length === 0 ? {} : {
            client: {
              consumer: "client",
              build: {
                rollupOptions: { input },
              },
            },
          }),
          ssr: {
            consumer: "server",
            resolve: {
              external: [...honoExternal],
              noExternal: ["hono-vite-config"],
            },
            build: {
              // 两次构建共用 Vite 输出目录，第二次保留已生成的 React 文件。
              ...(projects.length ? { emptyOutDir: false, copyPublicDir: false } : {}),
              rollupOptions: {
                input: honoEntry,
                output: {
                  entryFileNames: `${serverName}/index.js`,
                  chunkFileNames: `${serverName}/[name]-[hash].js`,
                  format: "es",
                },
              },
              target: "node20",
            },
          },
        },
      };
    },
    resolveId: {
      filter: { id: /\/index\.html$/ },
      handler(id) {
        if (pages.has(id)) return id;
      },
    },
    load: {
      filter: { id: /\/index\.html$/ },
      handler(id) {
        return pages.get(id);
      },
    },
    configResolved({ command, root, environments }) {
      const runtime = template.copy(runtimePath, { overwrite: true });
      runtime.getVariableDeclarationOrThrow("businessPort")
        .getInitializerIfKindOrThrow(SyntaxKind.NumericLiteral).setLiteralValue(businessPort);
      if (names.length) {
        runtime.getTypeAliasOrThrow("ProjectName").getTypeNodeOrThrow().transform(() =>
          ts.factory.createUnionTypeNode(names.map(name =>
            ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(name))
          ))
        );
      }

      const environment = runtime.getModuleOrThrow(command === "serve" ? "Development" : "Production");
      runtime.getVariableDeclarationOrThrow("environment").getInitializerOrThrow()
        .transform(() => environment.getNameNode().compilerNode);
      if (command === "serve") {
        environment.getVariableDeclarationOrThrow("port")
          .getInitializerIfKindOrThrow(SyntaxKind.NumericLiteral).setLiteralValue(port);
      } else {
        const output = resolve(root, (names.length ? environments.client : environments.ssr).build.outDir);
        environment.getVariableDeclarationOrThrow("distDirectory")
          .getInitializerIfKindOrThrow(SyntaxKind.StringLiteral)
          .setLiteralValue(normalizePath(relative(cwd, output)));
        environment.getVariableDeclarationOrThrow("projects")
          .getInitializerIfKindOrThrow(SyntaxKind.ArrayLiteralExpression)
          .addElements(names.map(name => writer => writer.quote(name)));
      }
      runtime.saveSync();
    },
    hotUpdate(options) {
      if (this.environment.name !== "ssr" || options.modules.length === 0) return;
      const honoModule = this.environment.moduleGraph.getModuleById(honoEntry);
      if (!honoModule) return;
      // 从 SSR 入口重新执行路由注册，监听器由模板中的 hot.data 保留。
      this.environment.moduleGraph.invalidateAll();
      return [honoModule];
    },
    async configureServer(server) {
      const environment = server.environments.ssr as RunnableDevEnvironment;
      const { default: projectServer } = await environment.runner.import<{
        default: import("@hono/node-server").ServerType;
      }>(honoEntry);
      server.httpServer?.once("close", () => projectServer.close());

      // Vite 查完静态文件后，前端路由回退到所属项目的入口。
      return () => {
        server.middlewares.use(async (request, response, next) => {
          const url = new URL(request.url!, `http://${host}:${businessPort}`);
          const name = url.pathname.split("/")[1];
          if (!names.includes(name)) return next();
          if (url.pathname === `/${name}`) {
            response.writeHead(307, { Location: `/${name}/${url.search}` }).end();
            return;
          }
          const path = `/${name}/index.html`;
          if (url.pathname !== path && url.pathname !== `/${name}/` && !request.headers.accept?.includes("text/html")) return next();
          const page = pages.get(normalizePath(join(server.config.root, name, "index.html")))!;
          try {
            const html = await server.transformIndexHtml(path, page, request.originalUrl);
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end(html);
          } catch (error) {
            next(error);
          }
        });
      };
    },
  };
}
