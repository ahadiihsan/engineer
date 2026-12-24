/** GitHub's own image hosts. Its `camo` host fetches from any site, so it is not one of them. */
const GITHUB_IMAGE_HOSTS: readonly string[] = [
  "avatars.githubusercontent.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
];

/** Hosts whose images the server's content policy allows (`PAGE_POLICY` in `http/middleware.rs`). */
function isAllowedImage(url: URL): boolean {
  if (url.origin === window.location.origin || url.protocol === "data:" || url.protocol === "blob:") return true;
  if (url.protocol !== "https:") return false;
  return (
    GITHUB_IMAGE_HOSTS.includes(url.hostname) ||
    (url.hostname === "github.com" && url.pathname.startsWith("/user-attachments/"))
  );
}

function parseUrl(source: string): URL | null {
  try {
    return new URL(source, window.location.href);
  } catch {
    return null;
  }
}

function replacementFor(image: HTMLImageElement, url: URL): Node {
  const alt = image.alt.trim();
  const label = `Image not loaded${alt ? `: ${alt}` : ""} (${url.hostname || url.protocol})`;
  // Links cannot be nested, and the one around the image is the one the author meant.
  if (image.closest("a")) return document.createTextNode(label);
  const link = document.createElement("a");
  link.href = url.href;
  link.textContent = label;
  return link;
}

/**
 * Replaces images from other sites with links. Loading one would let the text of an agent message
 * send data to that site. The result is not sanitized: sanitize it afterwards.
 */
export function linkRemoteImages(html: string): string {
  // Browsers read the old `<image>` tag as `<img>`.
  if (!/<ima?ge?\b/i.test(html)) return html;
  // The content of a template is inert: nothing loads or runs.
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const image of template.content.querySelectorAll("img")) {
    const source = image.getAttribute("src");
    if (!source) continue;
    const url = parseUrl(source);
    if (!url) image.remove();
    else if (!isAllowedImage(url)) image.replaceWith(replacementFor(image, url));
  }
  return template.innerHTML;
}
