import {
  formatVariantQuality,
  getFileNameFromUrl,
  parseHlsPlaylist,
  resourceKey,
  selectBestVariant,
  type HlsByteRange,
  type HlsPlaylist,
  type HlsSegment
} from "./hls";
import type {
  JobPatchMessage,
  OffscreenCancelMessage,
  OffscreenPauseMessage,
  OffscreenResumeMessage,
  OffscreenStartMessage,
  RuntimeMessage
} from "./types";

type DownloadResource = {
  url: string;
  byteRange?: HlsByteRange;
};

type HlsSession = {
  jobId: string;
  url: string;
  resources: DownloadResource[];
  buffers: Array<ArrayBuffer | undefined>;
  cache: Map<string, Promise<ArrayBuffer>>;
  pendingIndexes: number[];
  completedItems: number;
  bytesDownloaded: number;
  extension: "mp4" | "ts";
  outputFileName: string;
  selectedQuality?: string;
  controller?: AbortController;
  isPaused: boolean;
  isRunning: boolean;
  startedAt: number;
  elapsedBeforePause: number;
  currentRunStartedAt?: number;
};

const sessions = new Map<string, HlsSession>();
const concurrency = 4;

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (!("target" in message) || message.target !== "offscreen") {
    return false;
  }

  if (message.type === "offscreen:downloadHls") {
    void startOrResumeHls(message).catch((error: Error) => patchFailure(message.jobId, error));
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "offscreen:resume") {
    void startOrResumeHls(message).catch((error: Error) => patchFailure(message.jobId, error));
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "offscreen:pause") {
    pauseHls(message);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "offscreen:cancel") {
    cancelHls(message);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

async function startOrResumeHls(message: OffscreenStartMessage | OffscreenResumeMessage): Promise<void> {
  let session = sessions.get(message.jobId);
  if (session?.isRunning) {
    return;
  }

  if (!session) {
    session = await createSession(message.jobId, message.url);
    sessions.set(message.jobId, session);
  }

  session.isPaused = false;
  await pumpSession(session);
}

async function createSession(jobId: string, url: string): Promise<HlsSession> {
  patchJob(jobId, {
    stage: "resolving",
    message: "Загружаю HLS playlist",
    progress: 5
  });

  const controller = new AbortController();
  const playlistResult = await resolveMediaPlaylist(url, controller.signal);
  const playlist = playlistResult.playlist;

  if (playlist.encrypted) {
    throw new Error(`Плейлист зашифрован (${playlist.encryptionMethod}). Расширение не обходит DRM или HLS-шифрование.`);
  }

  if (playlist.segments.length === 0) {
    throw new Error("В HLS playlist не найдено ни одного медиа-сегмента.");
  }

  const resources = buildDownloadResources(playlist.segments);
  const extension = inferMergedExtension(playlist.segments);
  const outputFileName = getFileNameFromUrl(url, extension);

  patchJob(jobId, {
    stage: "downloading",
    message: "Скачиваю сегменты",
    progress: 10,
    totalItems: resources.length,
    selectedQuality: playlistResult.selectedQuality,
    outputFileName
  });

  return {
    jobId,
    url,
    resources,
    buffers: new Array<ArrayBuffer | undefined>(resources.length),
    cache: new Map<string, Promise<ArrayBuffer>>(),
    pendingIndexes: resources.map((_resource, index) => index),
    completedItems: 0,
    bytesDownloaded: 0,
    extension,
    outputFileName,
    selectedQuality: playlistResult.selectedQuality,
    isPaused: false,
    isRunning: false,
    startedAt: performance.now(),
    elapsedBeforePause: 0
  };
}

async function pumpSession(session: HlsSession): Promise<void> {
  if (session.pendingIndexes.length === 0) {
    finishSession(session);
    return;
  }

  session.controller = new AbortController();
  session.isRunning = true;
  session.currentRunStartedAt = performance.now();

  try {
    const workers = Array.from({ length: Math.min(concurrency, session.pendingIndexes.length) }, () =>
      downloadWorker(session, session.controller?.signal)
    );
    await Promise.all(workers);

    if (!session.isPaused) {
      finishSession(session);
    }
  } catch (error) {
    if (session.isPaused && error instanceof DOMException && error.name === "AbortError") {
      patchPaused(session);
      return;
    }

    session.controller?.abort();
    throw error;
  } finally {
    if (session.currentRunStartedAt !== undefined) {
      session.elapsedBeforePause += performance.now() - session.currentRunStartedAt;
    }
    session.isRunning = false;
    session.currentRunStartedAt = undefined;
    session.controller = undefined;
  }
}

async function downloadWorker(session: HlsSession, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    return;
  }

  while (!signal.aborted) {
    const index = session.pendingIndexes.shift();
    if (index === undefined) {
      return;
    }

    try {
      const resource = session.resources[index];
      const buffer = await downloadResource(session, resource, signal);
      session.buffers[index] = buffer;
      session.completedItems += 1;
      session.bytesDownloaded += buffer.byteLength;
      patchProgress(session);
    } catch (error) {
      if (session.buffers[index] === undefined && !session.pendingIndexes.includes(index)) {
        session.pendingIndexes.unshift(index);
      }
      throw error;
    }
  }
}

async function downloadResource(session: HlsSession, resource: DownloadResource, signal: AbortSignal): Promise<ArrayBuffer> {
  const key = resourceKey(resource.url, resource.byteRange);
  const existing = session.cache.get(key);
  if (existing) {
    return existing;
  }

  const promise = fetchBinary(resource, signal).catch((error: Error) => {
    session.cache.delete(key);
    throw error;
  });
  session.cache.set(key, promise);
  return promise;
}

function pauseHls(message: OffscreenPauseMessage): void {
  const session = sessions.get(message.jobId);
  if (!session) {
    return;
  }

  session.isPaused = true;
  session.controller?.abort();
  patchPaused(session);
}

function cancelHls(message: OffscreenCancelMessage): void {
  const session = sessions.get(message.jobId);
  session?.controller?.abort();
  sessions.delete(message.jobId);
}

async function resolveMediaPlaylist(
  url: string,
  signal: AbortSignal
): Promise<{ playlist: Extract<HlsPlaylist, { kind: "media" }>; selectedQuality?: string }> {
  const firstPlaylistText = await fetchText(url, signal);
  const firstPlaylist = parseHlsPlaylist(firstPlaylistText, url);

  if (firstPlaylist.kind === "media") {
    return { playlist: firstPlaylist };
  }

  const variant = selectBestVariant(firstPlaylist.variants);
  if (!variant) {
    throw new Error("В master playlist не найдено вариантов качества.");
  }

  const mediaPlaylistText = await fetchText(variant.url, signal);
  const mediaPlaylist = parseHlsPlaylist(mediaPlaylistText, variant.url);
  if (mediaPlaylist.kind !== "media") {
    throw new Error("Выбранный HLS variant не содержит медиа-сегменты.");
  }

  return {
    playlist: mediaPlaylist,
    selectedQuality: formatVariantQuality(variant)
  };
}

function buildDownloadResources(segments: HlsSegment[]): DownloadResource[] {
  const resources: DownloadResource[] = [];
  let lastInitKey: string | undefined;

  for (const segment of segments) {
    if (segment.initSegment) {
      const initKey = resourceKey(segment.initSegment.url, segment.initSegment.byteRange);
      if (initKey !== lastInitKey) {
        resources.push({
          url: segment.initSegment.url,
          byteRange: segment.initSegment.byteRange
        });
        lastInitKey = initKey;
      }
    }

    resources.push({
      url: segment.url,
      byteRange: segment.byteRange
    });
  }

  return resources;
}

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить playlist: HTTP ${response.status}`);
  }

  return response.text();
}

async function fetchBinary(resource: DownloadResource, signal: AbortSignal): Promise<ArrayBuffer> {
  const headers = new Headers();
  if (resource.byteRange) {
    headers.set("Range", resource.byteRange.header);
  }

  const response = await fetch(resource.url, { headers, signal });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить сегмент: HTTP ${response.status}`);
  }

  if (resource.byteRange && response.status !== 206) {
    throw new Error("Сервер не поддержал Range-запрос для byte-range сегмента.");
  }

  return response.arrayBuffer();
}

function finishSession(session: HlsSession): void {
  const missingIndex = session.buffers.findIndex((buffer) => buffer === undefined);
  if (missingIndex !== -1) {
    throw new Error(`Не удалось собрать файл: сегмент ${missingIndex + 1} не был скачан.`);
  }

  patchJob(session.jobId, {
    stage: "merging",
    message: "Склеиваю сегменты",
    progress: 90
  });

  const blob = new Blob(session.buffers as ArrayBuffer[], {
    type: session.extension === "mp4" ? "video/mp4" : "video/mp2t"
  });

  patchJob(session.jobId, {
    stage: "saving",
    message: "Сохраняю файл",
    progress: 96
  });
  saveBlob(blob, session.outputFileName);

  patchJob(session.jobId, {
    stage: "completed",
    message: "Файл сохранен через браузер",
    progress: 100,
    completedItems: session.resources.length,
    totalItems: session.resources.length,
    bytesDownloaded: session.bytesDownloaded,
    bytesPerSecond: calculateSpeed(session)
  });
  sessions.delete(session.jobId);
}

function patchProgress(session: HlsSession): void {
  const progress = 10 + Math.round((session.completedItems / session.resources.length) * 75);
  patchJob(session.jobId, {
    stage: "downloading",
    message: `Скачано ${session.completedItems} из ${session.resources.length}`,
    progress,
    completedItems: session.completedItems,
    totalItems: session.resources.length,
    bytesDownloaded: session.bytesDownloaded,
    bytesPerSecond: calculateSpeed(session)
  });
}

function patchPaused(session: HlsSession): void {
  patchJob(session.jobId, {
    stage: "paused",
    message: `Пауза: скачано ${session.completedItems} из ${session.resources.length}`,
    completedItems: session.completedItems,
    totalItems: session.resources.length,
    bytesDownloaded: session.bytesDownloaded,
    bytesPerSecond: calculateSpeed(session)
  });
}

function patchFailure(jobId: string, error: Error): void {
  patchJob(jobId, {
    stage: error.name === "AbortError" ? "cancelled" : "failed",
    message: error.name === "AbortError" ? "Загрузка отменена" : "Ошибка загрузки HLS",
    error: error.message
  });
}

function saveBlob(blob: Blob, fileName: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = `cdn-video-downloader/${fileName}`;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}

function inferMergedExtension(segments: HlsSegment[]): "mp4" | "ts" {
  const hasFragmentedMp4 = segments.some((segment) => {
    const values = [segment.url, segment.initSegment?.url].filter(Boolean).join(" ");
    return /\.(m4s|mp4|cmfv|cmfa)(?:[?#].*)?$/i.test(values);
  });

  return hasFragmentedMp4 ? "mp4" : "ts";
}

function calculateSpeed(session: HlsSession): number {
  const currentRunElapsed =
    session.currentRunStartedAt === undefined ? 0 : performance.now() - session.currentRunStartedAt;
  const elapsedSeconds = Math.max(1, (session.elapsedBeforePause + currentRunElapsed) / 1000);
  return Math.round(session.bytesDownloaded / elapsedSeconds);
}

function patchJob(jobId: string, patch: JobPatchMessage["patch"]): void {
  const message: JobPatchMessage = {
    target: "background",
    type: "job:patch",
    jobId,
    patch
  };
  chrome.runtime.sendMessage(message).catch(() => undefined);
}
