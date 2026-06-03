import { Clock, Download, DownloadCloud, Pause, Play, RotateCw, Search, X, createIcons } from "lucide";
import "./popup.css";
import type { DownloadHistoryEntry, DownloadJob, PopupState, RuntimeMessage, VideoCandidate } from "./types";

type RuntimeResponse = {
  ok: boolean;
  state?: PopupState;
  job?: DownloadJob;
  jobs?: DownloadJob[];
  error?: string;
};

const form = document.querySelector<HTMLFormElement>("#downloadForm");
const urlInput = document.querySelector<HTMLTextAreaElement>("#videoUrl");
const downloadButton = document.querySelector<HTMLButtonElement>("#downloadButton");
const scanButton = document.querySelector<HTMLButtonElement>("#scanButton");
const downloadAllButton = document.querySelector<HTMLButtonElement>("#downloadAllButton");
const resumeAllButton = document.querySelector<HTMLButtonElement>("#resumeAllButton");
const formError = document.querySelector<HTMLElement>("#formError");
const summaryText = document.querySelector<HTMLElement>("#summaryText");
const candidatesList = document.querySelector<HTMLElement>("#candidatesList");
const jobsList = document.querySelector<HTMLElement>("#jobsList");
const historyList = document.querySelector<HTMLElement>("#historyList");
const emptyCandidates = document.querySelector<HTMLElement>("#emptyCandidates");
const emptyJobs = document.querySelector<HTMLElement>("#emptyJobs");
const emptyHistory = document.querySelector<HTMLElement>("#emptyHistory");

let state: PopupState = { jobs: [], candidates: [], history: [] };
let pollTimer: number | undefined;
const iconSet = { Clock, Download, DownloadCloud, Pause, Play, RotateCw, Search, X };

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  void startManualDownloads();
});

scanButton?.addEventListener("click", () => {
  void scanActiveTab();
});

downloadAllButton?.addEventListener("click", () => {
  void startCandidateDownloads(state.candidates.map((candidate) => candidate.id));
});

resumeAllButton?.addEventListener("click", () => {
  void resumeAllDownloads();
});

document.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-action]");
  if (!button) {
    return;
  }

  const action = button.dataset.action;
  const id = button.dataset.id;
  if (!action || !id) {
    return;
  }

  if (action === "start-candidate") {
    void startCandidateDownloads([id]);
  }

  if (action === "pause-job") {
    void sendJobCommand("download:pause", id);
  }

  if (action === "resume-job") {
    void sendJobCommand("download:resume", id);
  }

  if (action === "cancel-job") {
    removeJobLocally(id);
    void sendJobCommand("download:cancel", id);
  }
});

void initialize();

async function initialize(): Promise<void> {
  await refreshState();
  await scanActiveTab();
  startPolling();
}

async function startManualDownloads(): Promise<void> {
  const url = urlInput?.value.trim() || "";
  if (!url) {
    setFormError("Вставьте одну или несколько ссылок.");
    return;
  }

  setFormError("");
  setBusy(downloadButton, true);
  const response = await sendRuntimeMessage({ type: "download:start", url });
  setBusy(downloadButton, false);
  handleStateResponse(response);

  if (response.ok && urlInput) {
    urlInput.value = "";
  }
}

async function startCandidateDownloads(candidateIds: string[]): Promise<void> {
  if (candidateIds.length === 0) {
    return;
  }

  removeCandidatesLocally(candidateIds);
  const response = await sendRuntimeMessage({ type: "download:start", candidateIds });
  handleStateResponse(response);
}

async function sendJobCommand(type: "download:pause" | "download:resume" | "download:cancel", jobId: string): Promise<void> {
  const response = await sendRuntimeMessage({ type, jobId });
  handleStateResponse(response);
}

async function resumeAllDownloads(): Promise<void> {
  setBusy(resumeAllButton, true);
  state = {
    ...state,
    jobs: state.jobs.map((job) =>
      job.stage === "paused" || job.stage === "failed"
        ? { ...job, stage: "downloading", message: "Продолжаю загрузку", error: undefined }
        : job
    )
  };
  render();
  const response = await sendRuntimeMessage({ type: "download:resumeAll" });
  setBusy(resumeAllButton, false);
  handleStateResponse(response);
}

async function scanActiveTab(): Promise<void> {
  setBusy(scanButton, true);
  const response = await sendRuntimeMessage({ type: "candidate:scanActiveTab" });
  setBusy(scanButton, false);
  handleStateResponse(response);
}

async function refreshState(): Promise<void> {
  const response = await sendRuntimeMessage({ type: "state:get" });
  handleStateResponse(response);
}

function startPolling(): void {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
  }

  pollTimer = window.setInterval(() => {
    void refreshState();
  }, 900);
}

function handleStateResponse(response: RuntimeResponse): void {
  if (!response.ok) {
    setFormError(response.error || "Не удалось выполнить действие.");
    return;
  }

  if (response.state) {
    state = response.state;
    render();
  }
}

function render(): void {
  renderSummary();
  renderCandidates();
  renderJobs();
  renderHistory();
  createIcons({ icons: iconSet });
}

function renderSummary(): void {
  const activeCount = state.jobs.filter(isRunning).length;
  const candidateCount = state.candidates.length;
  const historyCount = state.history.length;
  if (summaryText) {
    summaryText.textContent = `${candidateCount} найдено · ${activeCount} активных · ${historyCount} в истории`;
  }

  if (downloadAllButton) {
    downloadAllButton.disabled = candidateCount === 0;
  }

  if (resumeAllButton) {
    resumeAllButton.disabled = !state.jobs.some((job) => job.stage === "paused" || job.stage === "failed");
  }
}

function renderCandidates(): void {
  if (!candidatesList || !emptyCandidates) {
    return;
  }

  emptyCandidates.hidden = state.candidates.length > 0;
  candidatesList.replaceChildren(...state.candidates.slice(0, 12).map(renderCandidateCard));
}

function renderJobs(): void {
  if (!jobsList || !emptyJobs) {
    return;
  }

  emptyJobs.hidden = state.jobs.length > 0;
  jobsList.replaceChildren(...state.jobs.map(renderJobCard));
}

function renderHistory(): void {
  if (!historyList || !emptyHistory) {
    return;
  }

  emptyHistory.hidden = state.history.length > 0;
  historyList.replaceChildren(...state.history.slice(0, 10).map(renderHistoryCard));
}

function renderCandidateCard(candidate: VideoCandidate): HTMLElement {
  const card = createElement(
    "article",
    candidate.isCurrentPage
      ? "rounded-lg border-2 border-amber-400 bg-amber-50/70 p-3 shadow-sm shadow-amber-100"
      : "rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
  );
  const title = candidate.isCurrentPage ? "Current page" : candidate.title?.trim() || getDisplayName(candidate.url);
  card.innerHTML = `
    <div class="flex items-start gap-3">
      <div class="flex h-14 w-24 shrink-0 items-center justify-center rounded-md bg-slate-900 text-xs font-bold text-white">
        ${candidate.type.toUpperCase()}
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="${candidate.type === "hls" ? "border-sky-200 bg-sky-50 text-sky-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"} rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase">
                ${candidate.type}
              </span>
              ${
                candidate.isCurrentPage
                  ? `<span class="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-700">Текущая страница</span>`
                  : ""
              }
              <h3 class="truncate text-sm font-semibold text-slate-800" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
            </div>
            <p class="mt-1 truncate text-xs text-slate-500" title="${escapeHtml(candidate.url)}">${escapeHtml(candidate.url)}</p>
          </div>
          <button data-action="start-candidate" data-id="${escapeHtml(candidate.id)}" class="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700" type="button" title="Скачать">
            <i data-lucide="download" class="h-3.5 w-3.5"></i>
            Скачать
          </button>
        </div>
        <div class="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
          <span>${candidate.source === "network" ? "сеть" : "страница"}</span>
          <span>·</span>
          <span>${formatDate(candidate.detectedAt)}</span>
        </div>
      </div>
    </div>
  `;
  return card;
}

function renderJobCard(job: DownloadJob): HTMLElement {
  const progress = clampProgress(job.progress);
  const card = createElement(
    "article",
    job.isHighlighted
      ? "rounded-lg border-2 border-amber-400 bg-amber-50/70 p-3 shadow-sm shadow-amber-100"
      : "rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
  );
  const title = job.sourceTitle?.trim() || job.outputFileName || getDisplayName(job.url);
  card.innerHTML = `
    <div class="flex items-start gap-3">
      <div class="flex h-16 w-24 shrink-0 flex-col items-center justify-center rounded-md bg-slate-900 text-white">
        <span class="text-xs font-bold">${isHlsJob(job) ? "HLS" : "FILE"}</span>
        <span class="mt-1 text-[11px] text-slate-300">${Math.round(progress)}%</span>
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <h3 class="truncate text-sm font-semibold text-slate-800" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
            <p class="mt-0.5 truncate text-xs text-slate-500" title="${escapeHtml(job.url)}">${escapeHtml(job.error || job.message)}</p>
          </div>
          <div class="flex shrink-0 items-center gap-1">${renderJobButtons(job)}</div>
        </div>
        <div class="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
          <div class="${job.stage === "failed" ? "bg-red-500" : job.stage === "paused" ? "bg-amber-500" : "bg-sky-500"} h-full rounded-full transition-all" style="width: ${progress}%"></div>
        </div>
        <div class="mt-2 grid grid-cols-4 gap-2 text-[11px] text-slate-500">
          <span class="truncate">${stageLabel(job.stage)}</span>
          <span class="truncate">${formatSegments(job) || formatBytes(job.totalBytes)}</span>
          <span class="truncate">${formatBytes(job.bytesDownloaded) || "0 B"}</span>
          <span class="truncate text-right">${formatSpeed(job.bytesPerSecond)}</span>
        </div>
        ${job.selectedQuality ? `<p class="mt-1 truncate text-[11px] text-slate-500">${escapeHtml(job.selectedQuality)}</p>` : ""}
      </div>
    </div>
  `;
  return card;
}

function renderHistoryCard(entry: DownloadHistoryEntry): HTMLElement {
  const card = createElement("article", "rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm");
  const title = entry.fileName || getDisplayName(entry.url);
  card.innerHTML = `
    <div class="flex items-center gap-3">
      <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
        <i data-lucide="clock" class="h-4 w-4"></i>
      </div>
      <div class="min-w-0 flex-1">
        <h3 class="truncate text-sm font-semibold text-slate-700" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
        <p class="truncate text-xs text-slate-500">${formatDate(entry.completedAt)} · ${formatBytes(entry.bytesDownloaded) || "размер неизвестен"}</p>
      </div>
    </div>
  `;
  return card;
}

function renderJobButtons(job: DownloadJob): string {
  if (job.stage === "completed" || job.stage === "cancelled") {
    return "";
  }

  if (job.stage === "paused" || job.stage === "failed") {
    return `
      <button data-action="resume-job" data-id="${escapeHtml(job.id)}" class="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-emerald-600 hover:bg-emerald-50" type="button" title="Продолжить">
        <i data-lucide="play" class="h-4 w-4"></i>
      </button>
      <button data-action="cancel-job" data-id="${escapeHtml(job.id)}" class="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-red-600 hover:bg-red-50" type="button" title="Отменить">
        <i data-lucide="x" class="h-4 w-4"></i>
      </button>
    `;
  }

  return `
    <button data-action="pause-job" data-id="${escapeHtml(job.id)}" class="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50" type="button" title="Пауза">
      <i data-lucide="pause" class="h-4 w-4"></i>
    </button>
    <button data-action="cancel-job" data-id="${escapeHtml(job.id)}" class="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-red-600 hover:bg-red-50" type="button" title="Отменить">
      <i data-lucide="x" class="h-4 w-4"></i>
    </button>
  `;
}

async function sendRuntimeMessage(message: RuntimeMessage): Promise<RuntimeResponse> {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Нет связи с service worker."
    };
  }
}

function setBusy(button: HTMLButtonElement | null, isBusy: boolean): void {
  if (button) {
    button.disabled = isBusy;
  }
}

function setFormError(message: string): void {
  if (formError) {
    formError.textContent = message;
  }
}

function removeCandidatesLocally(candidateIds: string[]): void {
  const ids = new Set(candidateIds);
  state = {
    ...state,
    candidates: state.candidates.filter((candidate) => !ids.has(candidate.id))
  };
  render();
}

function removeJobLocally(jobId: string): void {
  state = {
    ...state,
    jobs: state.jobs.filter((job) => job.id !== jobId)
  };
  render();
}

function isRunning(job: DownloadJob): boolean {
  return !["completed", "cancelled", "failed", "paused"].includes(job.stage);
}

function isHlsJob(job: DownloadJob): boolean {
  return /\.m3u8(?:[?#].*)?$/i.test(job.url);
}

function stageLabel(stage: DownloadJob["stage"]): string {
  const labels: Record<DownloadJob["stage"], string> = {
    idle: "Ожидание",
    starting: "Старт",
    resolving: "Playlist",
    downloading: "Загрузка",
    merging: "Склейка",
    saving: "Сохранение",
    "browser-download": "Chrome",
    paused: "Пауза",
    completed: "Готово",
    cancelled: "Отменено",
    failed: "Ошибка"
  };

  return labels[stage];
}

function formatSegments(job: DownloadJob): string | undefined {
  if (!job.totalItems) {
    return undefined;
  }

  return `${job.completedItems || 0}/${job.totalItems}`;
}

function formatBytes(value: number | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatSpeed(value: number | undefined): string {
  const formatted = formatBytes(value);
  return formatted ? `${formatted}/s` : "0 B/s";
}

function formatDate(value: number): string {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(value);
}

function getDisplayName(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname.split("/").filter(Boolean).at(-1) || parsed.hostname;
  } catch {
    return url;
  }
}

function clampProgress(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function createElement<K extends keyof HTMLElementTagNameMap>(tagName: K, className: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName);
  element.className = className;
  return element;
}

function escapeHtml(value: string): string {
  const element = document.createElement("span");
  element.textContent = value;
  return element.innerHTML;
}
