import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Lets a Cloudflare quick tunnel reach the dev server for phone testing. Only affects pnpm dev, never a build.
    allowedHosts: [".trycloudflare.com"],
  },
});