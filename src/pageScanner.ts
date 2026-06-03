import type { VideoCandidateType } from "./types";

export type PageCandidate = {
  url: string;
  type: VideoCandidateType;
  source: "page";
  isCurrentPage?: boolean;
  title?: string;
  pageUrl: string;
};

const directVideoPattern = /\.(mp4|webm|mov|mkv)(?:[?#].*)?$/i;
const hlsPattern = /\.m3u8(?:[?#].*)?$/i;

export function scanPageForVideoCandidates(): PageCandidate[] {
  const candidates = new Map<string, PageCandidate>();
  const pageUrl = window.location.href;
  const pageTitle = document.title;

  addUrl(candidates, pageUrl, "Current page", true, pageUrl);

  for (const media of Array.from(document.querySelectorAll<HTMLVideoElement | HTMLAudioElement>("video, audio"))) {
    addUrl(candidates, media.currentSrc || media.src, media.title || media.getAttribute("aria-label") || pageTitle, false, pageUrl);
  }

  for (const source of Array.from(document.querySelectorAll<HTMLSourceElement>("source"))) {
    addUrl(candidates, source.src, source.title || source.type || pageTitle, false, pageUrl);
  }

  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    addUrl(candidates, link.href, link.textContent?.trim() || link.title || pageTitle, false, pageUrl);
  }

  for (const entry of performance.getEntriesByType("resource")) {
    addUrl(candidates, entry.name, pageTitle, false, pageUrl);
  }

  return [...candidates.values()];
}

function addUrl(
  candidates: Map<string, PageCandidate>,
  rawUrl: string | undefined,
  title: string | undefined,
  isCurrentPage: boolean,
  pageUrl: string
): void {
  if (!rawUrl) {
    return;
  }

  let url: string;
  try {
    url = new URL(rawUrl, pageUrl).toString();
  } catch {
    return;
  }

  const type = getCandidateType(url);
  if (!type || candidates.has(url)) {
    return;
  }

  candidates.set(url, {
    url,
    type,
    source: "page",
    isCurrentPage,
    title,
    pageUrl
  });
}

function getCandidateType(url: string): VideoCandidateType | undefined {
  if (hlsPattern.test(url)) {
    return "hls";
  }

  if (directVideoPattern.test(url)) {
    return "direct";
  }

  return undefined;
}
