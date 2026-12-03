import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // The client reads shared/permission-catalog.json, which sits outside
    // client/; the dev server only serves files it is allowed to.
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), "../shared"],
    },
    proxy: {
      "/api": "http://localhost:8070",
      "/auth": "http://localhost:8070",
      "/Shibboleth.sso": "http://localhost:8070",
    },
  },
  build: {
    outDir: "dist",
  },
});
