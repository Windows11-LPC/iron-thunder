/*
 * Resolve bundled model URLs. Local play reads the repository directly.
 * GitHub Pages is extremely slow for multi-megabyte binary assets on some
 * links, so the public build mirrors smaller files through jsDelivr. Heavy
 * files stay on GitHub (jsDelivr's gh endpoint rejects files over 20 MB).
 */
const PAGES_CDN = "https://gcore.jsdelivr.net/gh/Windows11-LPC/iron-thunder@main/";
const CDN_LIMIT = 20 * 1024 * 1024;

export function assetUrl(relativeUrl, metaUrl, { bytes = CDN_LIMIT, cdn = true } = {}) {
  const local = new URL(relativeUrl, metaUrl).href;
  if (!cdn || bytes > CDN_LIMIT || !location.hostname.endsWith(".github.io")) return local;
  const url = new URL(local);
  const marker = "/iron-thunder/";
  const at = url.pathname.indexOf(marker);
  if (at < 0) return local;
  return PAGES_CDN + url.pathname.slice(at + marker.length) + url.search;
}
