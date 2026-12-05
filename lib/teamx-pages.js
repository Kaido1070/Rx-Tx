// Shared Team-X public chapter image parser.
const TEAMX_BASE = "https://fareeqx.com";

export function parseTeamXCanvasPages(html) {
  return parseTeamXCanvasPageMeta(html).map((page) => page.url);
}

export function parseTeamXCanvasPageMeta(html) {
  const source = String(html ?? "");
  const marker = source.search(
    /<div\b[^>]*class=["'][^"']*\bimage_list\b[^"']*["'][^>]*>/i,
  );
  if (marker < 0) return [];

  // Only read descendants of image_list. Previously the parser scanned all
  // the way to <footer>, including unrelated linked recommendations/promos.
  const scoped = teamXImageListHtml(source.slice(marker, marker + 2_500_000));
  if (!scoped) return [];

  const canvasPages = extractTeamXPageTags(scoped, "canvas");
  if (canvasPages.length) return uniquePageMeta(canvasPages);

  return uniquePageMeta(extractTeamXPageTags(scoped, "img")).filter(
    (page) => !/logo|avatar|favicon|icon|profile|(?:^|[\/_-])ads?(?:[\/_-]|\.)|banner/i.test(page.url),
  );
}

// Return exactly the balanced image_list container, not its sibling content.
// Track nested divs; unrelated links outside the reader cannot become pages.
function teamXImageListHtml(html) {
  const tags = /<\/?div\b[^>]*>/gi;
  let depth = 0;
  let match;
  while ((match = tags.exec(html))) {
    if (/^<\/div\b/i.test(match[0])) {
      depth--;
      if (depth === 0) return html.slice(0, tags.lastIndex);
    } else {
      depth++;
    }
  }
  return html; // Fail open for malformed source HTML.
}

// Keep linked promotions out of the chapter, even when they sit inside the
// image_list. A chapter image does not link to a different series/novel.
function extractTeamXPageTags(html, tag) {
  const pages = [];
  const token = /<\/?a\b[^>]*>|<(?:canvas|img)\b[^>]*>/gi;
  const links = [];
  let match;
  while ((match = token.exec(html))) {
    const element = match[0];
    if (/^<\/a\b/i.test(element)) {
      links.pop();
      continue;
    }
    if (/^<a\b/i.test(element)) {
      const href = readAttr(element, "href");
      links.push(isTeamXPromotionalLink(href));
      continue;
    }
    if (!new RegExp(`^<${tag}\\b`, "i").test(element)) continue;
    if (links.some(Boolean)) continue;
    const url = readAttr(element, "data-src") ||
      readAttr(element, "data-lazy-src") ||
      readAttr(element, "data-original") ||
      readAttr(element, "data-url") ||
      readAttr(element, "data-lazy") ||
      (tag === "img" ? readAttr(element, "src") : "");
    if (!url || isTeamXPromoAsset(url)) continue;
    const width = tag === "canvas" ? readCanvasDimension(element, "width") : undefined;
    const height = tag === "canvas" ? readCanvasDimension(element, "height") : undefined;
    pages.push({
      url,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    });
  }
  return pages;
}

function isTeamXPromotionalLink(href) {
  if (!href) return false;
  try {
    const url = new URL(href, TEAMX_BASE);
    // Ignore only unrelated content links, not normal image CDN links.
    // Real reader pages may link to their full-resolution image. A link
    // to any HTML page, other chapter, novel, or external landing page is
    // promotional/navigation content rather than a chapter image.
    return !/\.(?:jpe?g|png|webp|gif|avif|bmp|svg)(?:$|[?#])/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isTeamXPromoAsset(url) {
  // The known recurring Lord of Truth novel banner is not a manga page.
  return /lord[-_\s]*(?:of[-_\s]*)?(?:the[-_\s]*)?truth/i.test(url);
}

function readCanvasDimension(attrs, name) {
  for (const attr of [name, `data-${name}`, `data-original-${name}`]) {
    const value = positiveDimension(readAttr(attrs, attr));
    if (value) return value;
  }

  const style = readAttr(attrs, "style");
  if (style) {
    const match = style.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)px\\b`, "i"));
    const value = positiveDimension(match?.[1]);
    if (value) return value;
  }

  return undefined;
}

function positiveDimension(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > 50000) return undefined;
  return Math.round(number * 100) / 100;
}

function extractTagUrls(html, tag, attrs) {
  const urls = [];
  const regex = new RegExp(`<${tag}\\b([^>]*)>`, "gi");
  let match;
  while ((match = regex.exec(html))) {
    for (const attr of attrs) {
      const value = readAttr(match[1], attr);
      if (value) {
        urls.push(value);
        break;
      }
    }
  }
  return urls;
}

function readAttr(input, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(input).match(
    new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`, "i"),
  );
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function uniquePageMeta(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (!value?.url || value.url.startsWith("data:")) continue;
    let absolute;
    try {
      const parsed = new URL(value.url.replaceAll(" ", "%20"), TEAMX_BASE);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) continue;
      absolute = parsed.toString();
    } catch {
      continue;
    }
    if (seen.has(absolute)) continue;
    seen.add(absolute);
    out.push({
      url: absolute,
      ...(value.width ? { width: value.width } : {}),
      ...(value.height ? { height: value.height } : {}),
    });
  }
  return out;
}

function decodeEntities(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}
