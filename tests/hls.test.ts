import assert from "node:assert/strict";
import {
  parseHlsPlaylist,
  resourceKey,
  selectBestVariant,
  type HlsByteRange
} from "../src/hls";

const master = parseHlsPlaylist(
  `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42e01e,mp4a.40.2"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
high/index.m3u8
`,
  "https://cdn.example.com/video/master.m3u8"
);

assert.equal(master.kind, "master");
if (master.kind === "master") {
  assert.equal(master.variants.length, 2);
  assert.equal(master.variants[0].url, "https://cdn.example.com/video/low/index.m3u8");
  assert.equal(selectBestVariant(master.variants)?.url, "https://cdn.example.com/video/high/index.m3u8");
}

const media = parseHlsPlaylist(
  `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXTINF:6.000,
segment-1.m4s
#EXT-X-BYTERANGE:512@1024
#EXTINF:6.000,
segment-2.m4s
#EXT-X-ENDLIST
`,
  "https://cdn.example.com/video/high/index.m3u8"
);

assert.equal(media.kind, "media");
if (media.kind === "media") {
  assert.equal(media.segments.length, 2);
  assert.equal(media.segments[0].url, "https://cdn.example.com/video/high/segment-1.m4s");
  assert.equal(media.segments[0].initSegment?.url, "https://cdn.example.com/video/high/init.mp4");
  assert.equal(media.segments[0].initSegment?.byteRange?.header, "bytes=0-719");
  assert.equal(media.segments[1].byteRange?.header, "bytes=1024-1535");
  assert.equal(media.isEndList, true);
}

const encrypted = parseHlsPlaylist(
  `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="key.bin"
#EXTINF:4,
segment.ts
`,
  "https://cdn.example.com/video/index.m3u8"
);

assert.equal(encrypted.kind, "media");
if (encrypted.kind === "media") {
  assert.equal(encrypted.encrypted, true);
  assert.equal(encrypted.encryptionMethod, "AES-128");
}

const byteRange: HlsByteRange = { length: 10, offset: 20, header: "bytes=20-29" };
assert.equal(resourceKey("https://cdn.example.com/a.ts", byteRange), "https://cdn.example.com/a.ts#bytes=20-29");

console.log("HLS parser tests passed");
