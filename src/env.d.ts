/// <reference types="@sanity/astro/module" />

type CloudflareRuntime = import("@astrojs/cloudflare").Runtime<{
  CF_VERSION_METADATA?: {
    id: string;
    tag: string;
    timestamp: string;
  };
}>;

declare namespace App {
  interface Locals extends CloudflareRuntime {}
}

interface ImportMetaEnv {
  readonly PUBLIC_SANITY_PROJECT_ID: string;
  readonly PUBLIC_SANITY_DATASET?: string;
  readonly PUBLIC_CF_WEB_ANALYTICS_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
