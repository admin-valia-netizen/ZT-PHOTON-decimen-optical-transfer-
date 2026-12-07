import type { Plugin } from "vite";

/** Standalone files have no sibling pages or assets. */
export function rewriteStandaloneLinks(license: string): Plugin {
  return {
    name: "rewrite-standalone-links",
    transformIndexHtml(html) {
      return html
        .replace('<a class="brand" href="../">ZT PHOTON</a>', '<span class="brand">ZT PHOTON</span>')
        .replace('Abre <a href="../receive/">Recibir</a> en el otro dispositivo.', 'Abre el receptor autónomo en el otro dispositivo.')
        .replace(/<link rel="(?:icon|apple-touch-icon)" href="\.\.\/photon-192\.png"[^>]*>/g, "")
        .replace(/<nav class="footer-links"[\s\S]*?<\/nav>/, () =>
          `<details><summary>Licencia MIT</summary><pre class="license-text">${license}</pre></details>`,
        );
    },
  };
}
