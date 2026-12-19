import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import honoReact2 from "hono-vite-config/plugin2";

export default defineConfig({
  plugins: [
    react(),
    honoReact2({
      hono: {
        path: "./src/index.ts",
        port: 3000,
      },
      renderer: {
        paths:[],//["../__PACKAGE_NAME__-renderer/src/index.tsx"],
      },
    }),
  ],
});
