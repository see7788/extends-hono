import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import honoReact2 from "hono-vite-config/plugin2";

const port = 3000;
const paths: `.${string}.tsx`[] = [];

export default defineConfig({
  plugins: [
    paths.length > 0 && react(),
    honoReact2({
      hono: {
        path: "./src/index.ts",
        port,
      },
      renderer: { paths },
    }),
  ],
});
