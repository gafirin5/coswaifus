/*
 * Dynamic document head manager for Coswaifus Archive.
 *
 * Mounted once inside the Router (see src/App.tsx). On every location or
 * catalog change it derives a page title, description, robots directive,
 * canonical URL, Open Graph / Twitter tags and JSON-LD from real catalog data
 * and writes them into <head>, reusing one managed tag per name/property and
 * removing stale JSON-LD blocks.
 */
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  TIER_LABEL,
  type ArchiveCatalog,
  type ArchiveWork,
} from "./archiveData";
import { useCatalog } from "./archiveStore";
import {
  buildTaxonomyIndex,
  resolveTaxonomyProfile,
  type TaxonomyKind,
  type TaxonomyProfile,
} from "./archiveTaxonomy";

const SITE_NAME = "Coswaifus Archive";
const JSONLD_ID = "coswaifus-seo-jsonld";
const LEGACY_JSONLD_ID = "umbra-seo-jsonld";

interface HeadPlan {
  title: string;
  description: string;
  robots: string;
  path: string;
  ogType: string;
  ogImage: string;
  ogImageAlt: string;
  jsonLd: Record<string, unknown> | null;
}

const HOME_DESCRIPTION =
  "Coswaifus Archive is a dark, editorial index of fictional character works by independent creators. Browse collections, cosplayers, characters and tags. 18+.";

function cleanPath(pathname: string): string {
  let path = pathname.replace(/\/+$/, "");
  if (path === "") path = "/";
  if (path === "/archive" || path.startsWith("/archive/")) {
    path = path.slice("/archive".length) || "/";
  }
  return path || "/";
}

function truncate(text: string, max: number): string {
  const value = text.replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function titleWithSite(name: string): string {
  const base = name.length > 60 ? truncate(name, 60) : name;
  return `${base} · ${SITE_NAME}`;
}

function tagLine(tags: string[] | undefined): string {
  if (!tags || tags.length === 0) return "";
  return tags
    .slice(0, 5)
    .map((tag) => `#${tag}`)
    .join(", ");
}

function absoluteOrigin(): string {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

function workDescription(work: ArchiveWork, collectionTitle?: string): string {
  const explicit = (work.description ?? "").trim();
  if (explicit) return truncate(explicit, 160);
  const parts = [
    `"${work.title}" is a fictional character work by ${work.creator}, filed under the ${TIER_LABEL[work.tier]} tier`,
  ];
  if (work.character?.trim()) parts[0] += ` featuring ${work.character.trim()}`;
  if (collectionTitle) parts[0] += ` in the ${collectionTitle} collection`;
  const tags = tagLine(work.tags);
  return truncate(`${parts[0]}${tags ? `, tagged ${tags}` : ""}.`, 160);
}

function collectionDescription(
  title: string,
  creator: string,
  description: string | undefined,
  tiers: string[],
  worksCount: number,
  tags: string[] | undefined,
): string {
  const explicit = (description ?? "").trim();
  if (explicit) return truncate(explicit, 160);
  const tierText = tiers.length
    ? ` spanning the ${tiers.map((tier) => TIER_LABEL[tier as keyof typeof TIER_LABEL] ?? tier).join(" / ")} tier${tiers.length === 1 ? "" : "s"}`
    : "";
  const countText = worksCount > 0 ? `${worksCount} fictional character work${worksCount === 1 ? "" : "s"}` : "fictional character works";
  const tagText = tagLine(tags);
  return truncate(`${title} gathers ${countText} by ${creator}${tierText}${tagText ? `, tagged ${tagText}` : ""}.`, 160);
}

function profileDescription(profile: TaxonomyProfile): string {
  const kindLabel = profile.kind === "cosplayer" ? "cosplayer" : profile.kind === "character" ? "character" : "tag";
  const name = profile.name;
  const blurb = profile.blurb.trim();
  const count = profile.works.length;
  if (blurb) return truncate(`${name} (${kindLabel}) on Coswaifus Archive: ${blurb}`, 160);
  const worksText = count > 0 ? `${count} fictional character work${count === 1 ? "" : "s"}` : "fictional character works";
  if (profile.kind === "cosplayer") {
    const collections = profile.collections.length
      ? ` and ${profile.collections.length} collection${profile.collections.length === 1 ? "" : "s"}`
      : "";
    return truncate(`Works by cosplayer ${name}: ${worksText}${collections} indexed on Coswaifus Archive.`, 160);
  }
  if (profile.kind === "character") {
    return truncate(`Works filed under the character ${name}: ${worksText} indexed on Coswaifus Archive.`, 160);
  }
  const tags = tagLine(profile.tags.map((entry) => entry.label));
  return truncate(`Works tagged ${name}: ${worksText} indexed on Coswaifus Archive${tags ? `, alongside ${tags}` : ""}.`, 160);
}

function galleryImages(works: ArchiveWork[], origin: string): string[] {
  const images: string[] = [];
  for (const work of works) {
    for (const photo of work.photos ?? []) {
      if (photo.url) images.push(photo.url.startsWith("http") ? photo.url : `${origin}${photo.url}`);
      else if (photo.file) images.push(`${origin}/media/${photo.file}`);
      if (images.length >= 6) return images;
    }
  }
  return images;
}

function isCatalog(value: unknown): value is ArchiveCatalog {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.works);
}

function buildPlan(catalog: ArchiveCatalog, path: string, origin: string): HeadPlan {
  const canonical = (routePath: string) => (routePath === "/" ? `${origin}/` : `${origin}${routePath}`);
  const fallbackImage = `${origin}/og-cover.png`;
  const noindex = "noindex, nofollow";
  const index = "index, follow";
  const jsonLdForPage = (name: string, description: string, url: string, type = "WebPage") => ({
    "@context": "https://schema.org",
    "@type": type,
    name,
    description,
    url,
  });

  if (path === "/") {
    return {
      title: "Coswaifus Archive — character work index",
      description: HOME_DESCRIPTION,
      robots: index,
      path: "/",
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive — a dark, editorial index of fictional character works. 18+.",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: SITE_NAME,
        url: canonical("/"),
        description: HOME_DESCRIPTION,
      },
    };
  }

  if (path.startsWith("/collection/")) {
    const slug = path.slice("/collection/".length);
    const preview = slug === "preview";
    if (preview) {
      return {
        title: titleWithSite("Collection preview"),
        description: "A preview layout for an upcoming Coswaifus Archive collection. Content appears here once published.",
        robots: noindex,
        path,
        ogType: "website",
        ogImage: fallbackImage,
        ogImageAlt: "Coswaifus Archive collection preview. 18+.",
        jsonLd: null,
      };
    }
    const work = catalog.works.find((item) => item.id === slug);
    if (work) {
      const collection = work.collectionSlug
        ? catalog.collections.find((item) => item.slug === work.collectionSlug)
        : undefined;
      const description = workDescription(work, collection?.title);
      const images = galleryImages([work], origin);
      return {
        title: titleWithSite(work.title),
        description,
        robots: index,
        path,
        ogType: "article",
        ogImage: `${origin}/og/collection/${encodeURIComponent(slug)}.png`,
        ogImageAlt: `${work.title} by ${work.creator} — Coswaifus Archive. 18+.`,
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "ImageGallery",
          name: work.title,
          description,
          url: canonical(path),
          ...(images.length ? { image: images } : {}),
          author: { "@type": "Person", name: work.creator },
          ...(collection ? { isPartOf: { "@type": "CollectionPage", name: collection.title, url: canonical(`/collection/${encodeURIComponent(collection.slug)}`) } } : {}),
        },
      };
    }
    const collection = catalog.collections.find((item) => item.slug === slug);
    if (collection) {
      const members = catalog.works.filter((item) => item.collectionSlug === collection.slug);
      const worksCount = members.length || collection.works || 0;
      const description = collectionDescription(
        collection.title,
        collection.creator,
        collection.description,
        collection.tiers ?? [],
        worksCount,
        collection.tags,
      );
      const images = galleryImages(members, origin);
      return {
        title: titleWithSite(collection.title),
        description,
        robots: index,
        path,
        ogType: "article",
        ogImage: `${origin}/og/collection/${encodeURIComponent(slug)}.png`,
        ogImageAlt: `${collection.title} by ${collection.creator} — Coswaifus Archive. 18+.`,
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "ImageGallery",
          name: collection.title,
          description,
          url: canonical(path),
          ...(images.length ? { image: images } : {}),
          author: { "@type": "Person", name: collection.creator },
        },
      };
    }
    return {
      title: titleWithSite("Collection"),
      description: "A fictional character work or collection on Coswaifus Archive, an editorial index of works by independent creators. 18+.",
      robots: noindex,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive collection. 18+.",
      jsonLd: null,
    };
  }

  const taxonomyMatch = /^\/(cosplayers|characters|tags)\/(.+)$/.exec(path);
  if (taxonomyMatch) {
    const kind: TaxonomyKind =
      taxonomyMatch[1] === "cosplayers" ? "cosplayer" : taxonomyMatch[1] === "characters" ? "character" : "tag";
    const rawSlug = taxonomyMatch[2];
    const taxonomy = buildTaxonomyIndex(catalog);
    const profile = resolveTaxonomyProfile(taxonomy, kind, rawSlug);
    if (profile) {
      const description = profileDescription(profile);
      const images = galleryImages(profile.works, origin);
      const kindLabel = kind === "cosplayer" ? "Cosplayer" : kind === "character" ? "Character" : "Tag";
      const resolvedSlug = encodeURIComponent(profile.slug);
      const ogKind = kind === "cosplayer" ? "creator" : kind;
      return {
        title: titleWithSite(profile.name),
        description,
        robots: index,
        path: `${taxonomyMatch[0].split("/").slice(0, 2).join("/")}/${resolvedSlug}`,
        ogType: "profile",
        ogImage: `${origin}/og/${ogKind}/${resolvedSlug}.png`,
        ogImageAlt: `${kindLabel} ${profile.name} on Coswaifus Archive. 18+.`,
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "ImageGallery",
          name: profile.name,
          description,
          url: canonical(`${taxonomyMatch[0].split("/").slice(0, 2).join("/")}/${resolvedSlug}`),
          ...(images.length ? { image: images } : {}),
          ...(kind === "cosplayer" ? { author: { "@type": "Person", name: profile.name } } : {}),
        },
      };
    }
    const kindLabel = kind === "cosplayer" ? "Cosplayer" : kind === "character" ? "Character" : "Tag";
    return {
      title: titleWithSite(kindLabel),
      description: `${kindLabel} profile on Coswaifus Archive, an editorial index of fictional character works by independent creators. 18+.`,
      robots: noindex,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: `Coswaifus Archive ${kindLabel.toLowerCase()} profile. 18+.`,
      jsonLd: null,
    };
  }

  if (path === "/cosplayers") {
    const description = "Browse cosplayers and creators indexed on Coswaifus Archive, with their works, collections and character credits.";
    return {
      title: titleWithSite("Cosplayers"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive cosplayers directory. 18+.",
      jsonLd: jsonLdForPage("Cosplayers", description, canonical(path), "CollectionPage"),
    };
  }
  if (path === "/characters") {
    const description = "Browse fictional characters indexed on Coswaifus Archive and the works, cosplayers and tags filed under each one.";
    return {
      title: titleWithSite("Characters"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive characters directory. 18+.",
      jsonLd: jsonLdForPage("Characters", description, canonical(path), "CollectionPage"),
    };
  }
  if (path === "/popular") {
    const description = "The most viewed fictional character works, cosplayers, characters and tags on Coswaifus Archive.";
    return {
      title: titleWithSite("Popular"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive popular works. 18+.",
      jsonLd: jsonLdForPage("Popular", description, canonical(path), "CollectionPage"),
    };
  }
  if (path === "/favorites") {
    return {
      title: titleWithSite("Favorites"),
      description: "Your saved works and collections on Coswaifus Archive, stored locally in this browser.",
      robots: noindex,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive favorites. 18+.",
      jsonLd: null,
    };
  }
  if (path === "/login") {
    return {
      title: titleWithSite("Sign in"),
      description: "Sign in to your Coswaifus Archive account to keep favorites and collections in one place.",
      robots: noindex,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive sign in. 18+.",
      jsonLd: null,
    };
  }
  if (path === "/info") {
    const description = "About Coswaifus Archive: a dark, editorial index of fictional character works, its collections, tiers and how the archive is organised.";
    return {
      title: titleWithSite("About"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "About Coswaifus Archive. 18+.",
      jsonLd: jsonLdForPage("About Coswaifus Archive", description, canonical(path)),
    };
  }
  if (path === "/tos") {
    const description = "Terms of use, content guidelines and the 18+ notice for Coswaifus Archive.";
    return {
      title: titleWithSite("Terms of Use"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive terms of use. 18+.",
      jsonLd: jsonLdForPage("Terms of Use", description, canonical(path)),
    };
  }
  if (path === "/contact") {
    const description = "How to contact the Coswaifus Archive team about the index, a collection, or a takedown request.";
    return {
      title: titleWithSite("Contact"),
      description,
      robots: index,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Contact Coswaifus Archive. 18+.",
      jsonLd: jsonLdForPage("Contact", description, canonical(path)),
    };
  }
  if (path === "/studio") {
    return {
      title: titleWithSite("Studio"),
      description: "Private workspace for managing Coswaifus Archive collections, works and uploads.",
      robots: noindex,
      path,
      ogType: "website",
      ogImage: fallbackImage,
      ogImageAlt: "Coswaifus Archive studio. 18+.",
      jsonLd: null,
    };
  }

  return {
    title: titleWithSite("Page not found"),
    description: "The page you requested is not part of Coswaifus Archive, an editorial index of fictional character works. 18+.",
    robots: noindex,
    path,
    ogType: "website",
    ogImage: fallbackImage,
    ogImageAlt: "Coswaifus Archive. 18+.",
    jsonLd: null,
  };
}

/* ------------------------------------------------------------------ */
/* Head tag management                                                */
/* ------------------------------------------------------------------ */

function upsertMeta(attribute: "name" | "property", key: string, content: string): void {
  const selector = `meta[${attribute}="${key}"]`;
  const matches = Array.from(document.head.querySelectorAll<HTMLMetaElement>(selector));
  let target = matches[0];
  for (const extra of matches.slice(1)) extra.remove();
  if (!target) {
    target = document.createElement("meta");
    target.setAttribute(attribute, key);
    document.head.appendChild(target);
  }
  if (target.getAttribute("content") !== content) target.setAttribute("content", content);
}

function upsertCanonical(href: string): void {
  const matches = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]'));
  let target = matches[0];
  for (const extra of matches.slice(1)) extra.remove();
  if (!target) {
    target = document.createElement("link");
    target.setAttribute("rel", "canonical");
    document.head.appendChild(target);
  }
  if (target.getAttribute("href") !== href) target.setAttribute("href", href);
}

function replaceJsonLd(data: Record<string, unknown> | null): void {
  for (const stale of Array.from(
    document.head.querySelectorAll(
      `script[data-seo-jsonld], script#${JSONLD_ID}, script#${LEGACY_JSONLD_ID}`,
    ),
  )) {
    stale.remove();
  }
  if (!data) return;
  const script = document.createElement("script");
  script.type = "application/ld+json";
  script.id = JSONLD_ID;
  script.setAttribute("data-seo-jsonld", "true");
  script.textContent = JSON.stringify(data).replace(/</g, "\\u003c");
  document.head.appendChild(script);
}

function applyHead(plan: HeadPlan, origin: string): void {
  document.title = plan.title;
  const canonicalHref = plan.path === "/" ? `${origin}/` : `${origin}${plan.path}`;

  upsertMeta("name", "description", plan.description);
  upsertMeta("name", "robots", plan.robots);
  upsertCanonical(canonicalHref);

  upsertMeta("property", "og:title", plan.title);
  upsertMeta("property", "og:description", plan.description);
  upsertMeta("property", "og:type", plan.ogType);
  upsertMeta("property", "og:url", canonicalHref);
  upsertMeta("property", "og:image", plan.ogImage);
  upsertMeta("property", "og:image:type", "image/png");
  upsertMeta("property", "og:image:width", "1200");
  upsertMeta("property", "og:image:height", "630");
  upsertMeta("property", "og:image:alt", plan.ogImageAlt);
  upsertMeta("property", "og:site_name", SITE_NAME);

  upsertMeta("name", "twitter:card", "summary_large_image");
  upsertMeta("name", "twitter:title", plan.title);
  upsertMeta("name", "twitter:description", plan.description);
  upsertMeta("name", "twitter:image", plan.ogImage);
  upsertMeta("name", "twitter:image:alt", plan.ogImageAlt);

  replaceJsonLd(plan.jsonLd);
}

/* ------------------------------------------------------------------ */
/* Component                                                          */
/* ------------------------------------------------------------------ */

function hasCatalogData(catalog: ArchiveCatalog): boolean {
  return (
    catalog.works.length > 0 ||
    catalog.collections.length > 0 ||
    catalog.creators.length > 0 ||
    catalog.popularTags.length > 0
  );
}

export default function ArchiveSeo() {
  const { pathname } = useLocation();
  const storeCatalog = useCatalog();
  const [fetchedCatalog, setFetchedCatalog] = useState<ArchiveCatalog | null>(null);

  /* Fallback catalog fetch when the shared store has nothing to show yet. */
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (hasCatalogData(storeCatalog)) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    fetch("/api/catalog", { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (cancelled || !isCatalog(data)) return;
        setFetchedCatalog({
          works: data.works,
          collections: Array.isArray(data.collections) ? data.collections : [],
          creators: Array.isArray(data.creators) ? data.creators : [],
          trending: Array.isArray(data.trending) ? data.trending : [],
          recentlyUpdated: Array.isArray(data.recentlyUpdated) ? data.recentlyUpdated : [],
          popularTags: Array.isArray(data.popularTags) ? data.popularTags : [],
        });
      })
      .catch(() => {
        /* offline / preview: keep local catalog */
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storeCatalog]);

  const catalog = hasCatalogData(storeCatalog) ? storeCatalog : fetchedCatalog ?? storeCatalog;

  useEffect(() => {
    const origin = absoluteOrigin();
    if (!origin) return;
    const path = cleanPath(pathname);
    const plan = buildPlan(catalog, path, origin);
    applyHead(plan, origin);
  }, [pathname, catalog]);

  return null;
}


