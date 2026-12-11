// Parsers for Team-X (fareeqx.com) listing, series and chapter pages.
// Selectors follow the site's current markup, cross-checked against the
// community-maintained Keiyoushi "TeamX" source (div.bsx, div.chapter-card
// with data-number/data-date, ul.pagination, div.image_list).
import { parseTeamXCanvasPageMeta } from "./teamx-pages.js";

export const TEAMX_BASE = "https://fareeqx.com";

// ---------- series archive: /series?page=N ----------
export function parseSeriesList(html) {
  const source = String(html ?? "");
  const out = [];
  const seen = new Set();
  const cards = source.split(/<div\b[^>]*class=["'][^"']*\bbsx\b[^"']*["'][^>]*>/i).slice(1);
  for (const card of cards) {
    const link = card.match(/<a\b[^>]*>/i)?.[0];
    if (!link) continue;
    const url = absolute(readAttr(link, "href"));
    const slug = seriesSlug(url);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const img = card.match(/<img\b[^>]*>/i)?.[0] ?? "";
    out.push({
      slug,
      url,
      title: readAttr(link, "title") || stripTags(card.match(/<div\b[^>]*class=["'][^"']*\btt\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]),
      cover: absolute(readAttr(img, "data-src") || readAttr(img, "src")) || undefined,
    });
  }
  return out;
}

export function lastPageNumber(html) {
  let max = 1;
  const re = /<a\b[^>]*class=["'][^"']*\bpage-link\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html ?? "")))) {
    const n = Number(stripTags(m[1]));
    if (Number.isInteger(n) && n > max) max = n;
    const href = readAttr(m[0], "href").match(/[?&]page=(\d+)/);
    if (href && Number(href[1]) > max) max = Number(href[1]);
  }
  return max;
}

export function hasNextPage(html) {
  return /<a\b[^>]*\brel=["']next["'][^>]*>/i.test(String(html ?? ""));
}

// ---------- series page: /series/<slug>?page=N ----------
export function parseSeriesDetails(html, slug) {
  const source = String(html ?? "");
  const titleBlock = source.match(/<div\b[^>]*class=["'][^"']*\bauthor-info-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const title = stripTags(titleBlock?.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i)?.[1]) ||
    readAttr(source.match(/<meta\b[^>]*property=["']og:title["'][^>]*>/i)?.[0] ?? "", "content") ||
    stripTags(source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const description = stripTags(source.match(/<div\b[^>]*class=["'][^"']*\breview-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]);
  const genreBlock = source.match(/<div\b[^>]*class=["'][^"']*\breview-author-info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? "";
  const genres = [...genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripTags(m[1])).filter(Boolean);
  const coverTag = source.match(/<div\b[^>]*class=["'][^"']*\btext-right\b[^"']*["'][^>]*>\s*<img\b[^>]*>/i)?.[0] ?? "";
  const cover = absolute(readAttr(coverTag.match(/<img\b[^>]*>/i)?.[0] ?? "", "src")) || undefined;
  const info = (label) => {
    const re = new RegExp(`<small\\b[^>]*>\\s*${label}\\s*:?\\s*<\\/small>\\s*<small\\b[^>]*>([\\s\\S]*?)<\\/small>`, "i");
    const value = stripTags(source.match(re)?.[1]);
    return value && value !== "غير معروف" ? value : undefined;
  };
  return {
    slug,
    url: `${TEAMX_BASE}/series/${slug}`,
    title,
    description: description || undefined,
    genres,
    cover,
    type: info("النوع"),
    status: info("الحالة"),
    artist: info("الرسام"),
    author: info("المؤلف"),
  };
}

// seriesUrl lets locked cards (whose link is href="#" + a buy modal) still get
// their real, unique chapter URL instead of collapsing into one "#" entry.
export function parseChapterCards(html, seriesUrl) {
  const source = String(html ?? "");
  const out = [];
  const parts = source.split(/(?=<div\b[^>]*class=["'][^"']*\bchapter-card\b[^"']*["'])/i)
    .filter((part) => /^<div\b[^>]*class=["'][^"']*\bchapter-card\b/i.test(part));
  for (const part of parts) {
    const open = part.match(/^<div\b[^>]*>/i)?.[0];
    if (!open) continue;
    // A card ends where the next card starts (split boundary); trim trailing page chrome.
    const body = part.split(/<ul\b[^>]*class=["'][^"']*\bpagination\b/i)[0];
    const link = body.match(/<a\b[^>]*href=[^>]*>/i)?.[0];
    if (!link) continue;
    const locked = /class=["'][^"']*\b(?:status-badge\s+)?locked\b[^"']*["']/i.test(body) || /#buyModel/i.test(link);
    const number = readAttr(open, "data-number") || stripTags(body.match(/chapter-number["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]).replace(/^الفصل\s*/, "");
    let url = absolute(readAttr(link, "href"));
    if (!/\/series\/[^/]+\/[^/?#]+/.test(url ? new URL(url).pathname : "")) {
      url = seriesUrl && number ? `${String(seriesUrl).replace(/\/+$/, "")}/${encodeURIComponent(number)}` : "";
    }
    if (!url) continue;
    const title = stripTags(body.match(/<div\b[^>]*class=["'][^"']*\bchapter-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const date = Number(readAttr(open, "data-date"));
    const invalidTitles = new Set([number, `الفصل ${number}`, `الفصل رقم ${number}`]);
    out.push({
      number,
      title: title && !invalidTitles.has(title) ? title : undefined,
      url,
      date: Number.isFinite(date) && date > 0 ? new Date(date * 1000).toISOString() : undefined,
      locked,
    });
  }
  return out;
}

// ---------- latest chapters feed: / and /?page=N ----------
export function parseLatestUpdates(html) {
  const source = String(html ?? "");
  const at = source.search(/<div\b[^>]*class=["'][^"']*\blast-chapter\b/i);
  if (at < 0) return [];
  const out = [];
  const boxes = source.slice(at).split(/<div\b[^>]*class=["']box["'][^>]*>/i).slice(1);
  for (const box of boxes) {
    const body = box.split(/<ul\b[^>]*class=["'][^"']*\bpagination\b/i)[0];
    const info = body.match(/<div\b[^>]*class=["'][^"']*\binfo\b[^"']*["'][^>]*>\s*<a\b[^>]*>/i)?.[0] ??
      body.match(/<a\b[^>]*href=["'][^"']*\/series\/[^"']+["'][^>]*>/i)?.[0];
    const slug = seriesSlug(absolute(readAttr(info?.match(/<a\b[^>]*>/i)?.[0] ?? "", "href")));
    if (!slug) continue;
    const chapters = [];
    for (const li of body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const text = stripTags(li[1]);
      const n = text.match(/الفصل\s*(?:رقم)?\s*([0-9]+(?:\.[0-9]+)?)/)?.[1];
      if (!n || chapters.some((c) => c.number === n)) continue;
      chapters.push({ number: n, locked: /\bfa-lock\b|buyModel/i.test(li[1]) });
    }
    out.push({ slug, title: stripTags(body.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1]) || undefined, chapters });
    if (/<ul\b[^>]*class=["'][^"']*\bpagination\b/i.test(box)) break;
  }
  return out;
}

// ---------- chapter reader ----------
export function parseChapterPages(html) {
  const source = String(html ?? "");
  // The site leaves an unbalanced </div> inside image_list on some chapters,
  // which makes a balanced-div scope stop early and drop the last pages.
  // The reader images carry a stable class, so prefer it when present.
  const start = source.search(/<div\b[^>]*class=["'][^"']*\bimage_list\b/i);
  if (start >= 0) {
    const region = source.slice(start);
    const direct = [];
    for (const m of region.matchAll(/<(?:img|canvas)\b[^>]*>/gi)) {
      if (!/class=["'][^"']*\bmanga-chapter-img\b/i.test(m[0])) continue;
      const url = readAttr(m[0], "data-src") || readAttr(m[0], "src");
      const abs = absolute(url);
      if (abs && !direct.includes(abs)) direct.push(abs);
    }
    if (direct.length) return direct.map((url) => ({ url }));
  }
  return parseTeamXCanvasPageMeta(source);
}

export function isChallenge(html, response) {
  return response?.headers?.get?.("cf-mitigated") === "challenge" ||
    /<title[^>]*>\s*(?:just a moment|attention required|access denied)/i.test(String(html ?? "")) ||
    /id=["']challenge-form["']/i.test(String(html ?? ""));
}

// ---------- helpers ----------
export function seriesSlug(url) {
  try {
    const u = new URL(url, TEAMX_BASE);
    const m = u.pathname.match(/^\/series\/([^/?#]+)\/?$/);
    return m ? decodeURIComponent(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

function absolute(value) {
  if (!value || value.startsWith("data:")) return "";
  try {
    const u = new URL(value.replaceAll(" ", "%20"), TEAMX_BASE);
    return u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function stripTags(value) {
  return decodeEntities(String(value ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function readAttr(input, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(input).match(
    new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`, "i"),
  );
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function decodeEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(Number(c)))
    .replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCodePoint(Number.parseInt(c, 16)))
    .replace(/&amp;/g, "&");
}
