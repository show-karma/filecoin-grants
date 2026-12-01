// @ts-check
import { defineConfig } from "astro/config";
import { loadEnv } from "vite";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "@astrojs/sitemap";
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import sanity from "@sanity/astro";

const { PUBLIC_SANITY_PROJECT_ID, PUBLIC_SANITY_DATASET } = loadEnv(
  process.env.NODE_ENV ?? "development",
  process.cwd(),
  "PUBLIC_",
);

// https://astro.build/config
export default defineConfig({
  site: "https://www.filpgf.io",
  trailingSlash: "ignore",
  integrations: [
    sitemap({ filter: (page) => !page.includes("/studio") }),
    react(),
    /*
     * Blog posts live in Sanity. The Studio is served at /studio as a static
     * page (hash router), so it needs no server function. useCdn is off because
     * posts are only read at build time, where a stale CDN copy would be a bug.
     */
    sanity({
      projectId: PUBLIC_SANITY_PROJECT_ID,
      dataset: PUBLIC_SANITY_DATASET ?? "production",
      apiVersion: "2026-10-01",
      useCdn: false,
      studioBasePath: "/studio",
    }),
    /*
     * Runs after @astrojs/cloudflare's astro:build:setup hook so React 19
     * resolves to react-dom/server.edge in the Worker bundle (preventing
     * MessageChannel ReferenceError from react-dom/server.browser).
     */
    {
      name: "cloudflare-react-edge",
      hooks: {
        "astro:build:setup": ({ vite, target }) => {
          if (target !== "server") return;
          vite.resolve ||= {};
          const alias = vite.resolve.alias ?? {};
          vite.resolve.alias = Array.isArray(alias)
            ? [
                ...alias.filter((entry) => entry.find !== "react-dom/server"),
                {
                  find: "react-dom/server",
                  replacement: "react-dom/server.edge",
                },
              ]
            : {
                ...alias,
                "react-dom/server": "react-dom/server.edge",
              };
        },
      },
    },
  ],
  /*
   * /edit uses signed HMAC cookies instead of Astro.session, so an in-memory
   * session driver prevents @astrojs/cloudflare from requiring a SESSION KV
   * namespace binding.
   */
  session: {
    driver: "memory",
  },
  /*
   * Static by default: every page is prerendered unless it opts out with
   * `export const prerender = false`. Only /, /kernel, /revenue-development,
   * /edit and /api/editor/* do. Edge caching (1h) and Markdown content
   * negotiation are handled in src/middleware.ts.
   */
  output: "static",
  adapter: cloudflare({
    imageService: "passthrough",
    platformProxy: {
      enabled: false,
    },
  }),
  vite: {
    plugins: [tailwindcss()],
  },
});
