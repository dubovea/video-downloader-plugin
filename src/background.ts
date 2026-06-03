import { getFileNameFromUrl, isLikelyDirectVideoUrl, isLikelyHlsUrl } from "./hls";
import type {
  AddCandidatesMessage,
  CancelDownloadMessage,
  DownloadHistoryEntry,
  DownloadJob,
  JobPatchMessage,
  OffscreenCancelMessage,
  OffscreenPauseMessage,
  OffscreenResumeMessage,
  OffscreenStartMessage,
  PauseDownloadMessage,
  PopupState,
  ResumeAllDownloadsMessage,
  ResumeDownloadMessage,
  RuntimeMessage,
  ScanActiveTabMessage,
  StartDownloadMessage,
  VideoCandidate,
  VideoCandidateType
} from "./types";

const historyStorageKey = "downloadHistory";
const jobs = new Map<string, DownloadJob>();
const candidates = new Map<string, VideoCandidate>();
const completedHistoryJobIds = new Set<string>();
let history: DownloadHistoryEntry[] = [];
let historyLoaded = false;
let activeTabId: number | undefined;
let highlightedJobId: string | undefined;

type DownloadDeltaWithBytes = chrome.downloads.DownloadDelta & {
  bytesReceived?: chrome.downloads.DoubleDelta;
};

void loadHistory();

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (message.type === "download:start") {
    startDownloads(message)
      .then((startedJobs) => sendResponse({ ok: true, jobs: startedJobs, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "state:get") {
    ensureHistoryLoaded()
      .then(() => sendResponse({ ok: true, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "candidate:scanActiveTab") {
    scanActiveTab(message)
      .then(() => sendResponse({ ok: true, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "download:cancel") {
    cancelDownload(message)
      .then((job) => sendResponse({ ok: true, job, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "download:pause") {
    pauseDownload(message)
      .then((job) => sendResponse({ ok: true, job, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "download:resume") {
    resumeDownload(message)
      .then((job) => sendResponse({ ok: true, job, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "download:resumeAll") {
    resumeAllDownloads(message)
      .then(() => sendResponse({ ok: true, state: getPopupState() }))
      .catch((error: Error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if ("target" in message && message.target === "background" && message.type === "candidate:addMany") {
    addCandidates(message, sender.tab?.id);
    sendResponse({ ok: true, state: getPopupState() });
    return false;
  }

  if ("target" in message && message.target === "background" && message.type === "job:patch") {
    applyJobPatch(message);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.downloads.onChanged.addListener((delta) => {
  const job = [...jobs.values()].find((candidate) => candidate.downloadId === delta.id);
  if (!job) {
    return;
  }

  const deltaWithBytes = delta as DownloadDeltaWithBytes;
  const patch: Partial<Omit<DownloadJob, "id" | "url">> = {};
  const bytesReceived = deltaWithBytes.bytesReceived?.current;
  const totalBytes = delta.totalBytes?.current;

  if (typeof bytesReceived === "number") {
    patch.bytesDownloaded = bytesReceived;
    patch.bytesPerSecond = calculateSpeed(job, bytesReceived);
  }

  if (typeof totalBytes === "number" && totalBytes > 0) {
    patch.totalBytes = totalBytes;
    patch.progress = Math.max(1, Math.min(99, Math.round(((bytesReceived || job.bytesDownloaded || 0) / totalBytes) * 100)));
  }

  if (delta.paused?.current) {
    patch.stage = "paused";
    patch.message = "Загрузка на паузе";
  }

  if (delta.state?.current === "complete") {
    patch.stage = "completed";
    patch.message = "Файл сохранен через загрузки Chrome";
    patch.progress = 100;
  }

  if (delta.state?.current === "interrupted") {
    patch.stage = "failed";
    patch.message = "Chrome прервал загрузку";
    patch.error = "Проверьте доступность ссылки и разрешения браузера.";
  }

  if (Object.keys(patch).length > 0) {
    updateJob(job.id, patch);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    clearCandidatesForTab(tabId);
  }

  if (tab.active) {
    activeTabId = tabId;
  }

  const url = changeInfo.url || tab.url;
  if (!url) {
    return;
  }

  addCandidateFromUrl(url, {
    source: "page",
    title: "Current page",
    pageUrl: url,
    tabId,
    isCurrentPage: true
  });
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  activeTabId = activeInfo.tabId;
  updateBadge();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearCandidatesForTab(tabId);
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) {
      return;
    }

    addCandidateFromUrl(details.url, {
      source: "network",
      tabId: details.tabId
    });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "media", "xmlhttprequest", "other"] }
);

async function startDownloads(message: StartDownloadMessage): Promise<DownloadJob[]> {
  await ensureHistoryLoaded();
  const urls = collectStartUrls(message);
  if (urls.length === 0) {
    throw new Error("Вставьте хотя бы одну ссылку на видео.");
  }

  const startedJobs: DownloadJob[] = [];
  for (const url of urls) {
    const candidate = findCandidateByUrl(url);
    const job = createJob(url, candidate);
    jobs.set(job.id, job);
    removeCandidateByUrl(url);
    startedJobs.push(job);
    void launchJob(job).catch((error: Error) => {
      updateJob(job.id, {
        stage: "failed",
        message: "Не удалось начать загрузку",
        error: error.message
      });
    });
  }

  highlightJob(startedJobs.at(-1)?.id);
  return startedJobs;
}

async function launchJob(job: DownloadJob): Promise<void> {
  if (isLikelyDirectVideoUrl(job.url)) {
    await startDirectDownload(job);
    return;
  }

  if (isLikelyHlsUrl(job.url)) {
    await startHlsDownload(job);
    return;
  }

  updateJob(job.id, {
    stage: "failed",
    message: "Поддерживаются прямые видеофайлы и HLS .m3u8",
    error: "Ссылка должна вести на .mp4, .webm, .mov, .mkv или .m3u8."
  });
}

async function startDirectDownload(job: DownloadJob): Promise<void> {
  const outputFileName = getFileNameFromUrl(job.url, inferDirectExtension(job.url));

  updateJob(job.id, {
    stage: "browser-download",
    message: "Передаю прямую ссылку в загрузки Chrome",
    progress: 5,
    startedAt: Date.now(),
    outputFileName
  });

  const downloadId = await chrome.downloads.download({
    url: job.url,
    filename: `cdn-video-downloader/${outputFileName}`,
    saveAs: false,
    conflictAction: "uniquify"
  });

  updateJob(job.id, {
    downloadId,
    message: "Chrome начал загрузку файла",
    progress: 10
  });
}

async function startHlsDownload(job: DownloadJob): Promise<void> {
  updateJob(job.id, {
    stage: "starting",
    message: "Готовлю обработчик HLS",
    progress: 2,
    startedAt: Date.now()
  });
  await ensureOffscreenDocument();

  const offscreenMessage: OffscreenStartMessage = {
    target: "offscreen",
    type: "offscreen:downloadHls",
    jobId: job.id,
    url: job.url
  };
  await chrome.runtime.sendMessage(offscreenMessage);
}

async function cancelDownload(message: CancelDownloadMessage): Promise<DownloadJob | undefined> {
  const job = jobs.get(message.jobId);
  if (!job) {
    return undefined;
  }

  if (job.downloadId !== undefined) {
    await chrome.downloads.cancel(job.downloadId).catch(() => undefined);
  }

  const offscreenMessage: OffscreenCancelMessage = {
    target: "offscreen",
    type: "offscreen:cancel",
    jobId: job.id
  };
  await chrome.runtime.sendMessage(offscreenMessage).catch(() => undefined);

  jobs.delete(job.id);
  if (highlightedJobId === job.id) {
    highlightedJobId = undefined;
  }
  return job;
}

async function pauseDownload(message: PauseDownloadMessage): Promise<DownloadJob | undefined> {
  const job = jobs.get(message.jobId);
  if (!job || job.stage === "paused") {
    return job;
  }

  if (job.downloadId !== undefined) {
    await chrome.downloads.pause(job.downloadId).catch(() => undefined);
  }

  if (isLikelyHlsUrl(job.url)) {
    const offscreenMessage: OffscreenPauseMessage = {
      target: "offscreen",
      type: "offscreen:pause",
      jobId: job.id
    };
    await chrome.runtime.sendMessage(offscreenMessage).catch(() => undefined);
  }

  updateJob(job.id, {
    stage: "paused",
    message: "Загрузка на паузе"
  });
  return jobs.get(job.id);
}

async function resumeDownload(message: ResumeDownloadMessage): Promise<DownloadJob | undefined> {
  const job = jobs.get(message.jobId);
  if (!job || (job.stage !== "paused" && job.stage !== "failed")) {
    return job;
  }

  updateJob(job.id, {
    stage: "downloading",
    message: "Продолжаю загрузку",
    error: undefined
  });

  if (job.downloadId !== undefined) {
    try {
      await chrome.downloads.resume(job.downloadId);
    } catch (error) {
      updateJob(job.id, {
        stage: "failed",
        message: "Не удалось продолжить загрузку Chrome",
        error: error instanceof Error ? error.message : "Попробуйте начать загрузку заново."
      });
    }
    return jobs.get(job.id);
  }

  if (isLikelyHlsUrl(job.url)) {
    await ensureOffscreenDocument();
    const offscreenMessage: OffscreenResumeMessage = {
      target: "offscreen",
      type: "offscreen:resume",
      jobId: job.id,
      url: job.url
    };
    await chrome.runtime.sendMessage(offscreenMessage);
  }

  return jobs.get(job.id);
}

async function resumeAllDownloads(_message: ResumeAllDownloadsMessage): Promise<void> {
  const resumableJobs = [...jobs.values()].filter((job) => job.stage === "paused" || job.stage === "failed");
  await Promise.allSettled(resumableJobs.map((job) => resumeDownload({ type: "download:resume", jobId: job.id })));
}

async function scanActiveTab(_message: ScanActiveTabMessage): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return;
  }

  activeTabId = tab.id;
  clearCandidatesForTab(tab.id);

  if (tab.url) {
    addCandidateFromUrl(tab.url, {
      source: "page",
      title: "Current page",
      pageUrl: tab.url,
      tabId: tab.id,
      isCurrentPage: true
    });
  }

  const contentCandidates = await chrome.tabs
    .sendMessage(tab.id, { target: "content", type: "content:scan" })
    .then((response: { candidates?: VideoCandidate[] } | undefined) => {
      if (response?.candidates) {
        addCandidates({
          target: "background",
          type: "candidate:addMany",
          candidates: response.candidates
        });
        return response.candidates.length;
      }
      return 0;
    })
    .catch(() => 0);

  if (contentCandidates === 0) {
    await scanTabDom(tab.id);
  }
}

async function scanTabDom(tabId: number): Promise<void> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: scanPageForVideoCandidatesInPage
  });

  const candidatesFromTab = results.flatMap((result) => result.result || []);
  if (candidatesFromTab.length === 0) {
    return;
  }

  addCandidates({
    target: "background",
    type: "candidate:addMany",
    candidates: candidatesFromTab.map((candidate) => ({ ...candidate, tabId }))
  });
}

function addCandidates(message: AddCandidatesMessage, senderTabId?: number): void {
  for (const candidate of message.candidates) {
    addCandidateFromUrl(candidate.url, {
      ...candidate,
      tabId: candidate.tabId ?? senderTabId
    });
  }
  updateBadge();
}

function addCandidateFromUrl(
  rawUrl: string,
  metadata: Partial<Omit<VideoCandidate, "id" | "url" | "type" | "detectedAt">>
): void {
  const url = normalizeCandidateUrl(rawUrl);
  if (!url) {
    return;
  }

  const type = getCandidateType(url);
  if (!type) {
    return;
  }

  const id = getCandidateId(url, type);
  if (hasJobForCandidateId(id)) {
    return;
  }

  const current = candidates.get(id);
  const incoming: VideoCandidate = {
    id,
    url,
    type,
    source: metadata.source || current?.source || "network",
    detectedAt: current?.detectedAt || Date.now(),
    isCurrentPage: metadata.isCurrentPage || url === metadata.pageUrl,
    title: metadata.title || (metadata.isCurrentPage ? "Current page" : current?.title),
    pageUrl: metadata.pageUrl || current?.pageUrl,
    tabId: metadata.tabId ?? current?.tabId
  };

  candidates.set(id, mergeCandidate(current, incoming));
  updateBadge();
}

function mergeCandidate(current: VideoCandidate | undefined, incoming: VideoCandidate): VideoCandidate {
  if (!current) {
    return incoming;
  }

  const preferred = candidateRank(incoming) > candidateRank(current) ? incoming : current;
  const fallback = preferred === incoming ? current : incoming;

  return {
    ...preferred,
    detectedAt: Math.min(current.detectedAt, incoming.detectedAt),
    isCurrentPage: current.isCurrentPage || incoming.isCurrentPage,
    pageUrl: preferred.pageUrl || fallback.pageUrl,
    tabId: preferred.tabId ?? fallback.tabId,
    title: preferred.isCurrentPage ? "Current page" : preferred.title || fallback.title
  };
}

function candidateRank(candidate: VideoCandidate): number {
  if (candidate.isCurrentPage) {
    return 100;
  }

  if (candidate.type === "hls" && /\/master\.m3u8(?:[?#].*)?$/i.test(candidate.url)) {
    return 80;
  }

  if (candidate.source === "page") {
    return 50;
  }

  return 10;
}

function clearCandidatesForTab(tabId: number): void {
  for (const [id, candidate] of candidates) {
    if (candidate.tabId === tabId) {
      candidates.delete(id);
    }
  }
  updateBadge();
}

function getVisibleCandidates(): VideoCandidate[] {
  const values = [...candidates.values()];
  if (activeTabId === undefined) {
    return values;
  }

  return values.filter((candidate) => candidate.tabId === activeTabId || candidate.source === "manual");
}

function findCandidateByUrl(url: string): VideoCandidate | undefined {
  const type = getCandidateType(url);
  if (type) {
    const id = getCandidateId(url, type);
    const candidate = candidates.get(id);
    if (candidate) {
      return candidate;
    }
  }

  return [...candidates.values()].find((candidate) => candidate.url === url);
}

function removeCandidateByUrl(url: string): void {
  const type = getCandidateType(url);
  if (type) {
    candidates.delete(getCandidateId(url, type));
  }

  for (const [id, candidate] of candidates) {
    if (candidate.url === url) {
      candidates.delete(id);
    }
  }
  updateBadge();
}

function hasJobForCandidateId(candidateId: string): boolean {
  return [...jobs.values()].some((job) => {
    const type = getCandidateType(job.url);
    return type ? getCandidateId(job.url, type) === candidateId : job.url === candidateId;
  });
}

function collectStartUrls(message: StartDownloadMessage): string[] {
  const values: string[] = [];
  if (message.url) {
    values.push(...splitUrls(message.url));
  }

  for (const url of message.urls || []) {
    values.push(...splitUrls(url));
  }

  for (const candidateId of message.candidateIds || []) {
    const candidate = candidates.get(candidateId) || [...candidates.values()].find((item) => item.url === candidateId);
    if (candidate) {
      values.push(candidate.url);
    }
  }

  return [...new Set(values.map(normalizeUrl))];
}

function applyJobPatch(message: JobPatchMessage): void {
  updateJob(message.jobId, message.patch);
}

function updateJob(jobId: string, patch: Partial<Omit<DownloadJob, "id" | "url">>): void {
  const current = jobs.get(jobId);
  if (!current) {
    return;
  }

  const next = { ...current, ...patch, updatedAt: Date.now() };
  jobs.set(jobId, next);

  if (next.stage === "completed") {
    void recordHistory(next);
  }
}

async function ensureOffscreenDocument(): Promise<void> {
  if (!chrome.offscreen) {
    throw new Error("Offscreen API недоступен. Обновите Chrome до версии 109 или выше.");
  }

  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl]
  });

  if (contexts.length > 0) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.BLOBS],
    justification: "Merge HLS media segments into a Blob URL and save the resulting video file."
  });
}

function createJob(url: string, candidate?: VideoCandidate): DownloadJob {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    url,
    stage: "starting",
    message: "Начинаю загрузку",
    progress: 0,
    createdAt: now,
    updatedAt: now,
    sourceTitle: candidate?.title,
    pageUrl: candidate?.pageUrl,
    isHighlighted: false
  };
}

function getPopupState(): PopupState {
  return {
    jobs: getIndexedJobs().sort((left, right) => right.createdAt - left.createdAt),
    candidates: getVisibleCandidates().sort((left, right) => {
      if (left.isCurrentPage !== right.isCurrentPage) {
        return left.isCurrentPage ? -1 : 1;
      }

      return right.detectedAt - left.detectedAt;
    }),
    history
  };
}

function getIndexedJobs(): DownloadJob[] {
  const currentPageCounts = new Map<string, number>();
  const sorted = [...jobs.values()].sort((left, right) => left.createdAt - right.createdAt);

  return sorted.map((job) => {
    const isCurrentPage = job.sourceTitle === "Current page";
    if (!isCurrentPage) {
      return { ...job, isHighlighted: job.id === highlightedJobId };
    }

    const key = job.sourceTitle || "Current page";
    const nextCount = (currentPageCounts.get(key) || 0) + 1;
    currentPageCounts.set(key, nextCount);

    return {
      ...job,
      sourceTitle: nextCount === 1 ? key : `${key} ${nextCount}`,
      isHighlighted: job.id === highlightedJobId
    };
  });
}

function highlightJob(jobId: string | undefined): void {
  highlightedJobId = jobId;
  for (const [id, job] of jobs) {
    jobs.set(id, { ...job, isHighlighted: id === jobId, updatedAt: Date.now() });
  }
}

async function loadHistory(): Promise<void> {
  const stored = await chrome.storage.local.get(historyStorageKey);
  const entries = stored[historyStorageKey];
  history = Array.isArray(entries) ? entries : [];
  historyLoaded = true;
}

async function ensureHistoryLoaded(): Promise<void> {
  if (!historyLoaded) {
    await loadHistory();
  }
}

async function recordHistory(job: DownloadJob): Promise<void> {
  await ensureHistoryLoaded();
  if (completedHistoryJobIds.has(job.id)) {
    return;
  }

  completedHistoryJobIds.add(job.id);
  history = [
    {
      id: crypto.randomUUID(),
      url: job.url,
      fileName: job.outputFileName,
      completedAt: Date.now(),
      bytesDownloaded: job.bytesDownloaded,
      selectedQuality: job.selectedQuality,
      pageUrl: job.pageUrl
    },
    ...history
  ].slice(0, 100);
  await chrome.storage.local.set({ [historyStorageKey]: history });
}

function updateBadge(): void {
  const count = getVisibleCandidates().length;
  chrome.action.setBadgeText({ text: count > 0 ? String(Math.min(count, 99)) : "" }).catch(() => undefined);
  chrome.action.setBadgeBackgroundColor({ color: "#0ea5e9" }).catch(() => undefined);
}

function calculateSpeed(job: DownloadJob, bytesDownloaded: number): number | undefined {
  const startedAt = job.startedAt || job.createdAt;
  const elapsedSeconds = Math.max(1, (Date.now() - startedAt) / 1000);
  return Math.round(bytesDownloaded / elapsedSeconds);
}

function splitUrls(value: string): string[] {
  return value
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("Вставьте ссылку на видео.");
  }

  const url = new URL(trimmed);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Поддерживаются только HTTP и HTTPS ссылки.");
  }

  return url.toString();
}

function normalizeCandidateUrl(value: string): string | undefined {
  try {
    return normalizeUrl(value);
  } catch {
    return undefined;
  }
}

function getCandidateType(url: string): VideoCandidateType | undefined {
  if (isLikelyHlsUrl(url)) {
    return "hls";
  }

  if (isLikelyDirectVideoUrl(url)) {
    return "direct";
  }

  return undefined;
}

function getCandidateId(url: string, type: VideoCandidateType): string {
  if (type !== "hls") {
    return url;
  }

  const parsed = new URL(url);
  const directory = parsed.pathname.replace(/\/[^/]*$/, "/");
  return `hls:${parsed.origin}${directory}`;
}

function inferDirectExtension(url: string): string {
  return new URL(url).pathname.match(/\.(mp4|webm|mov|mkv)$/i)?.[1].toLowerCase() || "mp4";
}

function scanPageForVideoCandidatesInPage(): Array<{
  url: string;
  type: VideoCandidateType;
  source: "page";
  isCurrentPage?: boolean;
  title?: string;
  pageUrl: string;
}> {
  const directVideoPattern = /\.(mp4|webm|mov|mkv)(?:[?#].*)?$/i;
  const hlsPattern = /\.m3u8(?:[?#].*)?$/i;
  const candidates = new Map<
    string,
    {
      url: string;
      type: VideoCandidateType;
      source: "page";
      isCurrentPage?: boolean;
      title?: string;
      pageUrl: string;
    }
  >();
  const pageUrl = window.location.href;
  const pageTitle = document.title;

  addUrl(pageUrl, "Current page", true);

  for (const media of Array.from(document.querySelectorAll<HTMLVideoElement | HTMLAudioElement>("video, audio"))) {
    addUrl(media.currentSrc || media.src, media.title || media.getAttribute("aria-label") || pageTitle, false);
  }

  for (const source of Array.from(document.querySelectorAll<HTMLSourceElement>("source"))) {
    addUrl(source.src, source.title || source.type || pageTitle, false);
  }

  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    addUrl(link.href, link.textContent?.trim() || link.title || pageTitle, false);
  }

  for (const entry of performance.getEntriesByType("resource")) {
    addUrl(entry.name, pageTitle, false);
  }

  return [...candidates.values()];

  function addUrl(rawUrl: string | undefined, title: string | undefined, isCurrentPage: boolean): void {
    if (!rawUrl) {
      return;
    }

    let url: string;
    try {
      url = new URL(rawUrl, pageUrl).toString();
    } catch {
      return;
    }

    const type = getType(url);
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

  function getType(url: string): VideoCandidateType | undefined {
    if (hlsPattern.test(url)) {
      return "hls";
    }

    if (directVideoPattern.test(url)) {
      return "direct";
    }

    return undefined;
  }
}
