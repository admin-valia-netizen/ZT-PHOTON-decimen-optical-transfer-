import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { viteSingleFile } from "vite-plugin-singlefile";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MAX_FILE_LABEL } from "./shared/protocol";
import { MAX_SNIPPET_LABEL } from "./shared/snippet";
import {
  DEFAULT_FRAME_BYTES,
  DEFAULT_TX_FPS,
  FRAME_BYTES_OPTIONS,
  TX_FPS_OPTIONS,
} from "./shared/send-settings";
import { htmlTokens } from "./build/html-tokens";
import { inlineZxingWasm } from "./build/inline-zxing-wasm";
import { useInlineVariants } from "./build/use-inline-variants";
import { rewriteStandaloneLinks } from "./build/rewrite-standalone-links";
import { standaloneCsp } from "./build/standalone-csp";
import { emitAs } from "./build/emit-as";
import { rootPwaHead } from "./build/root-pwa-head";

// Where the site is published, used only to make the social-card URLs absolute
// — scrapers are inconsistent about resolving relative ones. Override with
// VITE_SITE_URL when deploying somewhere else; nothing else depends on it, and
// the build still works under any subpath.
const SITE_URL = process.env.VITE_SITE_URL ?? "https://zt-photon.vercel.app/";

// HTTPS always: the receiver needs getUserMedia, and on insecure origins
// that API does not exist at all — a phone reaching this server over the LAN
// gets no camera on plain http (browser rule, localhost-only exemption).
// The generated cert is self-signed: tap through the warning once on the
// phone and the page is still a secure context, so the camera works.
//
// Modes:
//   (default)           the site — three pages, PWA, offline after first visit
//   demo                sender locked to the bundled payloads
//   standalone-send     one self-contained decimen-sender.html
//   standalone-receive  one self-contained decimen-receiver.html
//
// The plugins live in build/, one file each.

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};

/**
 * Short commit hash for the footer, "-dirty" appended when the build includes
 * uncommitted work. A standalone file found on a USB stick months later can
 * then say exactly what it was built from. "unknown" outside a git checkout
 * (a source tarball still has to build).
 */
function buildId(): string {
  const git = (cmd: string) =>
    execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  try {
    const hash = git("git rev-parse --short HEAD");
    return git("git status --porcelain").length > 0 ? `${hash}-dirty` : hash;
  } catch {
    return "unknown";
  }
}

/** Render a <select>'s options from the canonical lists in send-settings.ts. */
const selectOptions = (values: readonly number[], selected: number) =>
  values
    .map((v) => (v === selected ? `<option selected>${v}</option>` : `<option>${v}</option>`))
    .join("");

// One token set for every mode — the standalone pages carry these tokens too.
const license = readFileSync(resolve(__dirname, "LICENSE"), "utf8");

const TOKENS = {
  MAX_FILE_LABEL,
  MAX_SNIPPET_LABEL,
  SITE_URL,
  TX_FPS_OPTIONS: selectOptions(TX_FPS_OPTIONS, DEFAULT_TX_FPS),
  FRAME_BYTES_OPTIONS: selectOptions(FRAME_BYTES_OPTIONS, DEFAULT_FRAME_BYTES),
  APP_VERSION: pkg.version.replace(/\.0$/, ""),
  BUILD_ID: buildId(),
};

export default defineConfig(({ mode }) => {
  const standalone = mode === "standalone-send" || mode === "standalone-receive";
  const page = mode === "standalone-send" ? "send" : "receive";
  const outDir = "dist-standalone";

  if (standalone) {
    return {
      base: "./",
      // The bundled demo PNGs are fetched by relative URL, which a single file
      // has no way to satisfy — copying them here would just litter the output.
      publicDir: false,
      plugins: [
        htmlTokens(TOKENS),
        useInlineVariants(__dirname),
        inlineZxingWasm(),
        rewriteStandaloneLinks(license),
        standaloneCsp(page),
        viteSingleFile(),
        emitAs(outDir, `${page}/index.html`, `decimen-${page === "send" ? "sender" : "receiver"}.html`),
      ],
      // Workers are bundled in their own Rollup pass and do not inherit the
      // plugin list, so both plugins have to be registered again here.
      worker: { format: "iife", plugins: () => [useInlineVariants(__dirname), inlineZxingWasm()] },
      build: {
        outDir,
        emptyOutDir: false,
        assetsInlineLimit: Number.MAX_SAFE_INTEGER,
        rollupOptions: { input: resolve(__dirname, `${page}/index.html`) },
      },
    };
  }

  const commercial = mode !== "demo";
  return {
    base: "./",
    plugins: [
      {
        name: "photon-commercial-entry",
        transformIndexHtml: {
          order: "pre",
          handler(html, context) {
            if (!commercial && context.filename === resolve(__dirname, "index.html")) {
              return html.replace('<a class="header-note" href="./account/">Mi cuenta</a>', '<span class="header-note">De pantalla a cámara</span>');
            }
            if (!commercial || !/[/\\](send|receive)[/\\]index\.html$/.test(context.filename)) return html;
            return html.replace('src="./main.ts"', 'src="./licensed.ts"');
          },
        },
      },
      htmlTokens(TOKENS),
      basicSsl(),
      VitePWA({
        registerType: "autoUpdate",
        // We inject our own registration — see rootPwaHead().
        injectRegister: false,
        includeAssets: mode === "demo" ? ["success.png", "success-2mb.png"] : [],
        manifest: {
          id: "./",
          name: "ZT PHOTON",
          short_name: "ZT PHOTON",
          lang: "es",
          description:
            "Transferencia óptica de archivos y texto de una pantalla a una cámara.",
          theme_color: "#090f1e",
          background_color: "#090f1e",
          display: "standalone",
          start_url: "./",
          scope: "./",
          icons: [
            { src: "photon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "photon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
          ],
        },
        workbox: {
          // Without this a rebuilt site serves stale pages indefinitely.
          // `registerType: "autoUpdate"` gives the new worker skipWaiting(), so
          // it activates at once — but activating is not the same as taking
          // over: an already-open tab stays bound to the OLD worker, which goes
          // on serving the previous precache. The visible symptom is that a
          // hard reload shows your changes and an ordinary one undoes them,
          // because only the hard reload bypasses the service worker.
          // clientsClaim() makes the new worker adopt open clients immediately.
          clientsClaim: true,
          // The decoder wasm is 940 KB and is the whole point of caching this
          // app offline, so it has to be allowed past the default size limit.
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          globPatterns: ["**/*.{js,css,html,wasm,png,svg,txt,webp}"],
          globIgnores: ["og.png", "decimen_logo.svg", "success*.png"],
          navigateFallback: null,
        },
      }),
      rootPwaHead(),
      {
        name: "publish-static-assets",
        generateBundle() {
          this.emitFile({ type: "asset", fileName: "LICENSE.txt", source: license });
          if (mode !== "demo") {
            for (const fileName of ["photon-192.png", "photon-512.png", "photon-approved.webp"]) {
              const source = readFileSync(resolve(__dirname, "public", fileName));
              this.emitFile({ type: "asset", fileName, source });
            }
          }
        },
      },
    ],
    build: {
      copyPublicDir: mode === "demo",
      rollupOptions: {
        input: {
          index: resolve(__dirname, "index.html"),
          experimentalAuto: resolve(__dirname, "experimental/auto/index.html"),
          experimentalReceiver: resolve(__dirname, "receive-fast/index.html"),
          experimentalBenchmark: resolve(__dirname, "experimental/benchmark/index.html"),
          send: resolve(__dirname, "send/index.html"),
          receive: resolve(__dirname, "receive/index.html"),
          ...(commercial ? {
            account: resolve(__dirname, "account/index.html"),
            admin: resolve(__dirname, "admin/index.html"),
          } : {}),
        },
      },
    },
    // host: true on both so a phone on the LAN can reach either the dev server
    // or the built bundle that `npm run serve` previews.
    server: { host: true },
    preview: { host: true },
  };
});

