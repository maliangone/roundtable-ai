import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const BLOCKED_DEV_PREFIXES = ["/data/", "/data", "/server/", "/scripts/"];
const BLOCKED_DEV_EXTS = [".db", ".db-wal", ".db-shm", ".token", ".vbs", ".bat"];

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "deny-sensitive-local-files",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url || "").split("?")[0].toLowerCase();
          const blocked =
            BLOCKED_DEV_PREFIXES.some((p) => urlPath === p || urlPath.startsWith(p.endsWith("/") ? p : `${p}/`)) ||
            BLOCKED_DEV_EXTS.some((ext) => urlPath.endsWith(ext));
          if (blocked) {
            res.statusCode = 403;
            res.end("Forbidden");
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      strict: true,
      deny: ["**/data/**", "**/.env*", "**/*.db", "**/*.db-*", "**/*.token", "**/server/**", "**/scripts/**"],
    },
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.PORT || 3847}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
