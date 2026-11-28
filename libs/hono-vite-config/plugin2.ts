import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createServer } from "node:net";
import {
  createRunnableDevEnvironment,
  isRunnableDevEnvironment,
  normalizePath,
  type Plugin,
  type UserConfig,
} from "vite";
import { Eta } from "eta";
import { Project, SyntaxKind } from "ts-morph";

export type path_t = `.${string}/index.${"ts" | "tsx"}`;

type Options = {
  hono: {
    external?: readonly string[];
    path: path_t;
    port: number;
  };
  renderer: {
    paths: readonly path_t[];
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
}: Options): Plugin[] {
  type ReactProject = {
    entry: string;
    html: string;
    name: string;
    root: string;
  };
  type ReactProjectSource = Omit<ReactProject, "html">;

  const packageName = (root: string): string => {
    const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      name?: unknown;
    };
    if (typeof name !== "string" || !/^[A-Za-z0-9._~-]+$/.test(name)) {
      throw new Error(`package.json name must be one URL path segment: ${root}`);
    }
    return name;
  };

  if (
    !honoPath.startsWith(".")
    || isAbsolute(honoPath)
    || rendererPaths.some(path => !path.startsWith(".") || isAbsolute(path))
    || !/\/index\.(?:ts|tsx)$/.test(honoPath)
    || rendererPaths.some(path => !/\/index\.(?:ts|tsx)$/.test(path))
  ) {
    throw new Error(
      "Hono paths must be relative; renderer paths must be relative index.ts or index.tsx entries",
    );
  }
  if (!Number.isInteger(businessPort) || businessPort < 1 || businessPort > 65_535) {
    throw new Error("hono.port must be a valid external port string");
  }
  let developmentHonoPortPromise: Promise<number> | undefined;
  const developmentHonoPortGet = () => developmentHonoPortPromise ??= new Promise<number>((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, host, () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close();
        reject(new Error("failed to allocate an internal Hono port"));
        return;
      }
      probe.close(error => error ? reject(error) : resolvePort(address.port));
    });
  });

  const cwd = process.cwd();
  const host = "127.0.0.1";
  const hono = resolve(cwd, honoPath);
  if (!existsSync(hono) || !statSync(hono).isFile()) {
    throw new Error(`Hono entry not found: ${hono}`);
  }

  const projectSources: ReactProjectSource[] = rendererPaths.map(path => {
    const entry = resolve(cwd, path);
    if (!existsSync(entry) || !statSync(entry).isFile()) {
      throw new Error(`React entry not found: ${entry}`);
    }
    const root = dirname(entry);
    const index = join(root, "index.html");
    if (existsSync(index)) throw new Error(`React project must not provide index.html: ${index}`);
    const name = packageName(root);
    return {
      entry,
      name,
      root,
    };
  });
  if (new Set(projectSources.map(({ name }) => name)).size !== projectSources.length) {
    throw new Error("React package names must be unique");
  }

  let projects: ReactProject[] = [];
  const projectsPrepare = (temporaryRoot: string) => {
    rmSync(temporaryRoot, { recursive: true, force: true });
    projects = projectSources.map(project => ({
      ...project,
      html: join(temporaryRoot, project.name, "index.html"),
    }));
    const publicRoot = join(temporaryRoot, "public");
    let hasPublic = false;
    for (const project of projects) {
      mkdirSync(dirname(project.html), { recursive: true });
      const source = join(project.root, "public");
      if (!existsSync(source) || !statSync(source).isDirectory()) continue;
      cpSync(source, join(publicRoot, project.name), { recursive: true });
      hasPublic = true;
    }
    return { hasPublic, publicRoot };
  };

  const origin = `http://${host}:${String(businessPort)}`;
  const projectNames = projectSources.map(({ name }) => JSON.stringify(name)).join(", ");
  const distDirectory = "dist";
  const declareDirectory = join(dirname(hono), "declare");
  const runtimePath = join(declareDirectory, "hono.ts");
  const htmlTemplate = readFileSync(new URL("./index.html", import.meta.url), "utf8")
    .replace(/^\uFEFF/, "");
  const eta = new Eta();
  const honoEntry = normalizePath(hono);
  const runtimeEntry = "virtual:honoreact2:ssr-runtime";
  const runtimeModule = "\0honoreact2:ssr-runtime";
  const runtimeTemplatePatch = (template: string): string => template
    .replace(
      "const honoServer = <E extends Env>(hono: Hono<E>): ServerType => {",
      "const honoRuntimeKey = Symbol.for(\"extends-mcp.hono-runtime\");\nconst honoRuntimeHost = process as typeof process & { [honoRuntimeKey]?: { server: ServerType; fetch: (request: Request) => Promise<Response> } };\n\nconst honoServer = <E extends Env>(hono: Hono<E>): ServerType => {",
    )
    .replace(
      "  return serve({\n    fetch: runtimeFetch,\n    hostname: host,\n    port,\n  });\n};",
      "  const current = honoRuntimeHost[honoRuntimeKey];\n  if (current) {\n    current.fetch = runtimeFetch;\n    return current.server;\n  }\n  const runtime = { server: undefined as unknown as ServerType, fetch: runtimeFetch };\n  runtime.server = serve({ fetch: request => runtime.fetch(request), hostname: host, port });\n  honoRuntimeHost[honoRuntimeKey] = runtime;\n  return runtime.server;\n};",
    );
  const runtimeSource = `
import projectServer from ${JSON.stringify(honoEntry)};

const serverRead = (server) => {
  if (
    !server
    || typeof server.close !== "function"
    || typeof server.closeAllConnections !== "function"
    || typeof server.listening !== "boolean"
  ) {
    throw new Error("The Hono project entry must default export the Node Server");
  }
  return server;
};

const server = serverRead(projectServer);
if (import.meta.hot) {
  import.meta.hot.accept(${JSON.stringify(honoEntry)}, module => {
    // A failed transform is already reported by Vite and supplies no module.
    // Keep the last valid application serving instead of turning a source
    // error into a Node process failure.
    if (!module) return;
    let nextServer;
    try {
      nextServer = serverRead(module.default);
    } catch (error) {
      console.error(error);
      return;
    }
    if (nextServer !== server) {
      console.error(new Error(
        "honoServer must preserve the Node Server during a hot update",
      ));
    }
  });
}

export default server;
`;

  const plugin: Plugin = {
    name: "honoreact2",
    enforce: "pre",
    async config(_config, { command }) {
      const developmentHonoPort = await developmentHonoPortGet();
      const developmentHonoOrigin = `http://${host}:${String(developmentHonoPort)}`;
      const development = command === "serve";
      const runtimeTemplate = runtimeTemplatePatch(readFileSync(
        new URL("./hono.ts", import.meta.url),
        "utf8",
      ).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
      const runtimeProject = new Project({
        skipFileDependencyResolution: true,
        useInMemoryFileSystem: true,
      });
      const runtimeFile = runtimeProject.createSourceFile("hono.ts", runtimeTemplate);
      runtimeFile.getVariableDeclarationOrThrow("host").setInitializer(JSON.stringify(host));
      runtimeFile.getVariableDeclarationOrThrow("port").setInitializer(
        String(development ? developmentHonoPort : businessPort),
      );
      runtimeFile.getVariableDeclarationOrThrow("origin").setInitializer(JSON.stringify(origin));
      runtimeFile.getVariableDeclarationOrThrow("projects").setInitializer(
        `[${projectNames}] as const`,
      );
      runtimeFile.getVariableDeclarationOrThrow("distDirectory").setInitializer(
        JSON.stringify(distDirectory),
      );
      runtimeFile.getTypeAliasOrThrow("ProjectName").setType(
        projectSources.map(({ name }) => JSON.stringify(name)).join(" | ") || "never",
      );
      const generatedRuntimeSource = runtimeFile.getFullText().replace(/(?:\r?\n)+$/, "");
      mkdirSync(declareDirectory, { recursive: true });
      writeFileSync(
        runtimePath,
        `\uFEFF${generatedRuntimeSource.replace(/\r?\n/g, "\r\n")}\r\n`,
        "utf8",
      );
      const temporaryRoot = resolve(
        cwd,
        "node_modules",
        ".vite",
        "hono-vite-config",
        development ? "development" : "production",
      );
      const { hasPublic, publicRoot } = projectsPrepare(temporaryRoot);
      for (const project of projects) {
        writeFileSync(
          project.html,
          eta.renderString(htmlTemplate, {
            title: project.name,
            entry: (() => {
              const relativeEntry = normalizePath(relative(dirname(resolve(project.html)), resolve(project.entry)));
              return development
                ? `/@fs/${normalizePath(resolve(project.entry))}`
                : relativeEntry.startsWith(".") ? relativeEntry : `./${relativeEntry}`;
            })(),
            projects: projectSources.map(({ name }) => name),
          }),
          "utf8",
        );
      }
      const common: UserConfig = {
        base: "/",
        publicDir: hasPublic ? publicRoot : false,
        root: temporaryRoot,
      };
      if (development) {
        return {
          ...common,
          appType: "custom",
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
                target: developmentHonoOrigin,
                ws: true,
              },
            },
            strictPort: true,
          },
        };
      }

      return {
        ...common,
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
                emptyOutDir: true,
                outDir: resolve(cwd, distDirectory),
                rollupOptions: {
                  input: Object.fromEntries(projects.map(({ html, name }) => [name, html])),
                },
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
              emptyOutDir: true,
              outDir: resolve(cwd, distDirectory, packageName(cwd)),
              rollupOptions: {
                input: honoEntry,
                output: { entryFileNames: "index.js", format: "es" },
              },
              target: "node20",
            },
          },
        },
      };
    },
    resolveId(id) {
      if (id === runtimeEntry) return runtimeModule;
    },
    load(id) {
      if (id === runtimeModule) return runtimeSource;
    },
    hotUpdate(options) {
      if (this.environment.name !== "ssr" || options.modules.length === 0) return;
      const honoModule = this.environment.moduleGraph.getModuleById(honoEntry);
      if (!honoModule) return;
      // Partial invalidation can replay side-effect registrations against a stale generation.
      // Rebuild the SSR graph while the runtime accept boundary preserves the Node listener.
      this.environment.moduleGraph.invalidateAll();
      return [honoModule];
    },
    async configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        try {
          if (request.method !== "GET" || !request.url) return next();
          const url = new URL(request.url, origin);
          const project = projects.find(({ name }) => (
            url.pathname === `/${name}` || url.pathname.startsWith(`/${name}/`)
          ));
          if (!project) return next();
          if (url.pathname === `/${project.name}`) {
            response.statusCode = 307;
            response.setHeader("Location", `/${project.name}/${url.search}`);
            response.end();
            return;
          }
          if (!request.headers.accept?.includes("text/html")) return next();
          const html = await server.transformIndexHtml(
            url.pathname,
            readFileSync(project.html, "utf8"),
          );
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(html);
        } catch (error) {
          next(error);
        }
      });
      const environment = server.environments.ssr;
      if (!isRunnableDevEnvironment(environment)) {
        throw new Error("honoreact2 requires a runnable Vite SSR environment");
      }
      type ProjectServer = {
        close(callback?: (error?: Error) => void): void;
        closeAllConnections(): void;
        listening: boolean;
      };
      const serverRead = (loaded: Record<string, unknown>): ProjectServer => {
        const projectServer = loaded.default as Partial<ProjectServer> | undefined;
        if (
          !projectServer
          || typeof projectServer.close !== "function"
          || typeof projectServer.closeAllConnections !== "function"
          || typeof projectServer.listening !== "boolean"
        ) {
          throw new Error("The Hono project entry must default export the Node Server");
        }
        return projectServer as ProjectServer;
      };
      const projectServer = serverRead(
        await environment.runner.import<Record<string, unknown>>(runtimeEntry),
      );
      server.httpServer?.once("close", () => projectServer.close());
    },
  };

  return [plugin];
}
