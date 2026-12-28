import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Writes the files the kiosk page needs into index.html, as a list nothing loads by itself. The kiosk's offline copy
// (public/kiosk-sw.js) reads it, so a tablet that restarts before the Wi-Fi is back still has every file it opens with.
function kioskFileList(): Plugin {
  return {
    name: "eebra-kiosk-file-list",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        if (!bundle) return [];
        const chunks = Object.values(bundle).filter((file) => file.type === "chunk");
        const start = chunks.find((chunk) => chunk.facadeModuleId?.endsWith("/pages/KioskPage.tsx"));
        // Without the list a tablet would only fail much later, on a wall with no Wi-Fi
        if (!start) throw new Error("The kiosk page's own file wasn't found in the build");
        const wanted = new Set<string>();
        const add = (fileName: string) => {
          if (wanted.has(fileName)) return;
          wanted.add(fileName);
          chunks.find((chunk) => chunk.fileName === fileName)?.imports.forEach(add);
        };
        add(start.fileName);
        return [{ tag: "meta", attrs: { name: "kiosk-files", content: [...wanted].map((name) => `/${name}`).join(" ") }, injectTo: "head" }];
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), kioskFileList()],
  // The open source packages in the build ask for their licences to travel with it
  build: { license: { fileName: "licences.txt" } },
  server: {
    port: 5173,
    // Lets a Cloudflare quick tunnel reach the dev server for phone testing. Only affects pnpm dev, never a build.
    allowedHosts: [".trycloudflare.com"],
  },
});