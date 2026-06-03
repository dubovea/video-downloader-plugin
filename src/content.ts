import { scanPageForVideoCandidates } from "./pageScanner";

let scanTimer: number | undefined;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "content" || message.type !== "content:scan") {
    return false;
  }

  const candidates = scanPageForVideoCandidates();
  sendCandidates(candidates);
  sendResponse({ ok: true, candidates });
  return false;
});

sendCandidates(scanPageForVideoCandidates());

const observer = new MutationObserver(() => {
  window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(() => sendCandidates(scanPageForVideoCandidates()), 700);
});

observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["src", "href"]
});

function sendCandidates(candidates: ReturnType<typeof scanPageForVideoCandidates>): void {
  if (candidates.length === 0) {
    return;
  }

  chrome.runtime.sendMessage({
    target: "background",
    type: "candidate:addMany",
    candidates
  }).catch(() => undefined);
}
