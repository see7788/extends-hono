/// <reference types="vite/client" />
import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Env } from "hono";

const host = "127.0.0.1";
const businessPort = 3000; // AST：替换为 vite.config.ts 配置的 hono.port
const origin = `http://${host}:${businessPort}`;
const honoUrl = (name: ProjectName) => new URL(`/${name}/`, origin).toString();
export type ProjectName = never; // AST：替换为 React 包名的字符串字面量联合类型，无页面时保留 never

type HonoServer = <E extends Env>(hono: Hono<E>) => ServerType;

namespace Development {
  export const port = 0; // AST：开发时填入 Vite 代理使用的 Hono 内部端口

  export const honoServer: HonoServer = hono => {
    const runtime: { server?: ServerType; app: typeof hono } = import.meta.hot!.data;
    runtime.app = hono;
    return runtime.server ??= serve({
      fetch: request => runtime.app.fetch(request),
      hostname: host,
      port,
    });
  };
}

namespace Production {
  export const port = businessPort;
  const projects: ProjectName[] = []; // AST：生产时填入 React 包名列表
  const distDirectory = "dist"; // AST：生产时填入 Vite 输出目录相对项目根目录的路径

  export const honoServer: HonoServer = hono => {
    const staticApp = new Hono().use("*", serveStatic({ root: distDirectory }));
    const fetch = async (request: Request): Promise<Response> => {
      const response = await hono.fetch(request);
      if (response.status !== 404) return response;
      const url = new URL(request.url);
      const name = url.pathname.split("/")[1];
      const renderer = projects.some(project => project === name);
      if (!renderer && name !== "assets") return response;
      const staticResponse = await staticApp.fetch(request);
      if (
        staticResponse.status !== 404
        || !renderer
        || request.method !== "GET"
        || !request.headers.get("accept")?.includes("text/html")
      ) {
        return staticResponse;
      }
      url.pathname = `/${name}/index.html`;
      return staticApp.fetch(new Request(url, request));
    };

    return serve({ fetch, hostname: host, port });
  };
}

const environment = Production; // AST：开发时选用 Development，构建时选用 Production
export default { ...environment, honoUrl, host, origin };
