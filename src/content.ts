type CandidateType = "hls" | "direct";

type CandidatePayload = {
  url: string;
  type: CandidateType;
  source: "page";
  isCurrentPage?: boolean;
  title?: string;
  pageUrl: string;
};

const directVideoPattern = /\.(mp4|webm|mov|mkv)(?:[?#].*)?$/i;
const hlsPattern = /\.m3u8(?:[?#].*)?$/i;
let scanTimer: number | undefined;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "content" || message.type !== "content:scan") {
    return false;
  }

  const candidates = scanPage();
  sendCandidates(candidates);
  sendResponse({ ok: true, candidates });
  return false;
});

sendCandidates(scanPage());

const observer = new MutationObserver(() => {
  window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(() => sendCandidates(scanPage()), 700);
});

observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["src", "href"]
});

function scanPage(): CandidatePayload[] {
  const candidates = new Map<string, CandidatePayload>();

  addUrl(candidates, window.location.href, "Current page", true);

  for (const media of Array.from(document.querySelectorAll<HTMLVideoElement | HTMLAudioElement>("video, audio"))) {
    addUrl(candidates, media.currentSrc || media.src, media.title || media.getAttribute("aria-label") || document.title);
  }

  for (const source of Array.from(document.querySelectorAll<HTMLSourceElement>("source"))) {
    addUrl(candidates, source.src, source.title || source.type || document.title);
  }

  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    addUrl(candidates, link.href, link.textContent?.trim() || link.title || document.title);
  }

  for (const entry of performance.getEntriesByType("resource")) {
    addUrl(candidates, entry.name, document.title);
  }

  return [...candidates.values()];
}

function addUrl(
  candidates: Map<string, CandidatePayload>,
  rawUrl: string | undefined,
  title?: string,
  isCurrentPage = false
): void {
  if (!rawUrl) {
    return;
  }

  let url: string;
  try {
    url = new URL(rawUrl, window.location.href).toString();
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
    pageUrl: window.location.href
  });
}

function getCandidateType(url: string): CandidateType | undefined {
  if (hlsPattern.test(url)) {
    return "hls";
  }

  if (directVideoPattern.test(url)) {
    return "direct";
  }

  return undefined;
}

function sendCandidates(candidates: CandidatePayload[]): void {
  if (candidates.length === 0) {
    return;
  }

  chrome.runtime.sendMessage({
    target: "background",
    type: "candidate:addMany",
    candidates
  }).catch(() => undefined);
}
