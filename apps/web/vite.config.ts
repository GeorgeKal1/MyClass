import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * The PDF viewer's data files (character maps for CJK/Greek fonts, the 14 standard fonts, the image
 * decoders): served at /pdfjs/ while developing and copied into the build. pdf.js asks for them
 * only when a PDF needs them.
 */
function pdfjsAssets(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const dirs = ["cmaps", "standard_fonts", "wasm", "iccs"];
  let outDir = "dist";
  return {
    name: "myclass-pdfjs-assets",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "/").split("?")[0]).replace(/^\/+/, "");
        const [dir] = rel.split("/");
        const file = path.resolve(root, rel);
        if (!dirs.includes(dir) || !file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        res.setHeader("Cache-Control", "public, max-age=3600");
        if (file.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      for (const dir of dirs) fs.cpSync(path.join(root, dir), path.join(outDir, "pdfjs", dir), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": {
        // Override to run a second copy side by side (e.g. API_PROXY_TARGET=http://localhost:8788)
        target: process.env.API_PROXY_TARGET ?? "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
});
