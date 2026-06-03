export type DownloadStage =
  | "idle"
  | "starting"
  | "resolving"
  | "downloading"
  | "merging"
  | "saving"
  | "browser-download"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export type DownloadJob = {
  id: string;
  url: string;
  stage: DownloadStage;
  message: string;
  progress: number;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedItems?: number;
  totalItems?: number;
  bytesDownloaded?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  selectedQuality?: string;
  outputFileName?: string;
  sourceTitle?: string;
  pageUrl?: string;
  isHighlighted?: boolean;
  error?: string;
  downloadId?: number;
};

export type VideoCandidateType = "hls" | "direct";

export type VideoCandidate = {
  id: string;
  url: string;
  type: VideoCandidateType;
  source: "page" | "network" | "manual";
  detectedAt: number;
  isCurrentPage?: boolean;
  title?: string;
  pageUrl?: string;
  tabId?: number;
};

export type DownloadHistoryEntry = {
  id: string;
  url: string;
  fileName?: string;
  completedAt: number;
  bytesDownloaded?: number;
  selectedQuality?: string;
  pageUrl?: string;
};

export type PopupState = {
  jobs: DownloadJob[];
  candidates: VideoCandidate[];
  history: DownloadHistoryEntry[];
};

export type StartDownloadMessage = {
  type: "download:start";
  url?: string;
  urls?: string[];
  candidateIds?: string[];
};

export type GetStateMessage = {
  type: "state:get";
};

export type CancelDownloadMessage = {
  type: "download:cancel";
  jobId: string;
};

export type PauseDownloadMessage = {
  type: "download:pause";
  jobId: string;
};

export type ResumeDownloadMessage = {
  type: "download:resume";
  jobId: string;
};

export type ResumeAllDownloadsMessage = {
  type: "download:resumeAll";
};

export type ScanActiveTabMessage = {
  type: "candidate:scanActiveTab";
};

export type AddCandidatesMessage = {
  target: "background";
  type: "candidate:addMany";
  candidates: Array<Pick<VideoCandidate, "url" | "type" | "source" | "title" | "pageUrl" | "tabId" | "isCurrentPage">>;
};

export type ContentScanMessage = {
  target: "content";
  type: "content:scan";
};

export type OffscreenStartMessage = {
  target: "offscreen";
  type: "offscreen:downloadHls";
  jobId: string;
  url: string;
};

export type OffscreenCancelMessage = {
  target: "offscreen";
  type: "offscreen:cancel";
  jobId: string;
};

export type OffscreenPauseMessage = {
  target: "offscreen";
  type: "offscreen:pause";
  jobId: string;
};

export type OffscreenResumeMessage = {
  target: "offscreen";
  type: "offscreen:resume";
  jobId: string;
  url: string;
};

export type JobPatchMessage = {
  target: "background";
  type: "job:patch";
  jobId: string;
  patch: Partial<Omit<DownloadJob, "id" | "url">>;
};

export type RuntimeMessage =
  | StartDownloadMessage
  | GetStateMessage
  | CancelDownloadMessage
  | PauseDownloadMessage
  | ResumeDownloadMessage
  | ResumeAllDownloadsMessage
  | ScanActiveTabMessage
  | AddCandidatesMessage
  | ContentScanMessage
  | OffscreenStartMessage
  | OffscreenCancelMessage
  | OffscreenPauseMessage
  | OffscreenResumeMessage
  | JobPatchMessage;
