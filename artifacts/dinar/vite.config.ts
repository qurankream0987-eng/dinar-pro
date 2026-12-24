import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

import runtimeErrorOverlay from '@replit/vite-plugin-runtime-error-modal';

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

/**
 * DINAR NEXT E6: the Orval-generated contract builds every endpoint schema at module scope
 * (`export const X = zod.object(...)`). Building a schema has no side effects, so the calls are
 * annotated pure and the schemas the app never uses are dropped from the bundle.
 */
function pureGeneratedSchemas(): Plugin {
  return {
    name: 'dinar-pure-generated-schemas',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replaceAll('\\', '/');
      if (normalized.endsWith('/lib/api-zod/src/generated/api.ts')) {
        return { code: code.replace(/\bzod\./g, '/*#__PURE__*/ zod.'), map: null };
      }
      if (normalized.endsWith('/lib/global/src/index.ts')) {
        return {
          code: code.replace(
            /export const countryByCode = new Map\(([^;]+)\);/,
            'export const countryByCode = /*#__PURE__*/ (() => new Map($1))();',
          ),
          map: null,
        };
      }
      return null;
    },
  };
}

/** The neon look ships its own font (src/cards.css), so that build asks no font server for one. */
function ownFontOnly(): Plugin {
  return {
    name: 'jassim-own-font',
    transformIndexHtml: (html) =>
      process.env.VITE_JASSIM_LOOK === 'neon'
        ? html
            .replace(/<noscript>\s*<link[^>]*fonts\.googleapis[^>]*>\s*<\/noscript>/, '')
            .replace(/\s*<link[^>]*fonts\.(?:googleapis|gstatic)\.com[^>]*>/g, '')
        : html,
  };
}

export default defineConfig({
  base: basePath,
  plugins: [
    ownFontOnly(),
    pureGeneratedSchemas(),
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== 'production' &&
    process.env.REPL_ID !== undefined
      ? [
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("maplibre-gl")) return "vendor-maplibre";
          if (id.includes("framer-motion")) return "vendor-motion";
          if (id.includes("@radix-ui")) return "vendor-radix";
          if (id.includes("@tanstack")) return "vendor-query";
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("tailwind-merge") || id.includes("/clsx/") || id.includes("class-variance-authority")) return "vendor-style";
          if (id.includes("/zod/")) return "vendor-zod";
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) return "vendor-react";
        },
      },
    },
  },
  server: {
    proxy: { "/api": { target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8080" } },
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
