export type HlsByteRange = {
  length: number;
  offset: number;
  header: string;
};

export type HlsInitSegment = {
  url: string;
  byteRange?: HlsByteRange;
};

export type HlsSegment = {
  url: string;
  duration?: number;
  title?: string;
  byteRange?: HlsByteRange;
  initSegment?: HlsInitSegment;
};

export type HlsVariant = {
  url: string;
  bandwidth?: number;
  averageBandwidth?: number;
  width?: number;
  height?: number;
  codecs?: string;
  name?: string;
};

export type HlsPlaylist =
  | {
      kind: "master";
      variants: HlsVariant[];
      encrypted: false;
    }
  | {
      kind: "media";
      segments: HlsSegment[];
      encrypted: boolean;
      encryptionMethod?: string;
      targetDuration?: number;
      isEndList: boolean;
    };

type AttributeMap = Record<string, string>;

export function parseHlsPlaylist(text: string, playlistUrl: string): HlsPlaylist {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const variants: HlsVariant[] = [];
  const segments: HlsSegment[] = [];
  let pendingVariantAttributes: AttributeMap | undefined;
  let pendingDuration: number | undefined;
  let pendingTitle: string | undefined;
  let pendingByteRange: HlsByteRange | undefined;
  let lastByteRangeEnd = -1;
  let currentInitSegment: HlsInitSegment | undefined;
  let encrypted = false;
  let encryptionMethod: string | undefined;
  let targetDuration: number | undefined;
  let isEndList = false;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      pendingVariantAttributes = parseAttributes(line.slice("#EXT-X-STREAM-INF:".length));
      continue;
    }

    if (line.startsWith("#EXTINF:")) {
      const extInf = line.slice("#EXTINF:".length);
      const [durationValue, titleValue] = splitFirst(extInf, ",");
      const duration = Number.parseFloat(durationValue);
      pendingDuration = Number.isFinite(duration) ? duration : undefined;
      pendingTitle = titleValue || undefined;
      continue;
    }

    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      pendingByteRange = parseByteRange(line.slice("#EXT-X-BYTERANGE:".length), lastByteRangeEnd);
      lastByteRangeEnd = pendingByteRange.offset + pendingByteRange.length - 1;
      continue;
    }

    if (line.startsWith("#EXT-X-MAP:")) {
      const attributes = parseAttributes(line.slice("#EXT-X-MAP:".length));
      const uri = attributes.URI;
      currentInitSegment = uri
        ? {
            url: resolveHlsUrl(uri, playlistUrl),
            byteRange: attributes.BYTERANGE ? parseByteRange(attributes.BYTERANGE, -1) : undefined
          }
        : undefined;
      continue;
    }

    if (line.startsWith("#EXT-X-KEY:")) {
      const attributes = parseAttributes(line.slice("#EXT-X-KEY:".length));
      const method = attributes.METHOD;
      if (method && method !== "NONE") {
        encrypted = true;
        encryptionMethod = method;
      }
      continue;
    }

    if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      const value = Number.parseFloat(line.slice("#EXT-X-TARGETDURATION:".length));
      targetDuration = Number.isFinite(value) ? value : undefined;
      continue;
    }

    if (line === "#EXT-X-ENDLIST") {
      isEndList = true;
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    if (pendingVariantAttributes) {
      variants.push(toVariant(pendingVariantAttributes, line, playlistUrl));
      pendingVariantAttributes = undefined;
      continue;
    }

    segments.push({
      url: resolveHlsUrl(line, playlistUrl),
      duration: pendingDuration,
      title: pendingTitle,
      byteRange: pendingByteRange,
      initSegment: currentInitSegment
    });
    pendingDuration = undefined;
    pendingTitle = undefined;
    pendingByteRange = undefined;
  }

  if (variants.length > 0) {
    return { kind: "master", variants, encrypted: false };
  }

  return { kind: "media", segments, encrypted, encryptionMethod, targetDuration, isEndList };
}

export function selectBestVariant(variants: HlsVariant[]): HlsVariant | undefined {
  return [...variants].sort((left, right) => scoreVariant(right) - scoreVariant(left))[0];
}

export function formatVariantQuality(variant: HlsVariant): string {
  const resolution = variant.width && variant.height ? `${variant.width}x${variant.height}` : "unknown resolution";
  const bandwidth = variant.bandwidth ? `${Math.round(variant.bandwidth / 1000)} kbps` : "unknown bitrate";
  return `${resolution}, ${bandwidth}`;
}

export function getFileNameFromUrl(url: string, extension: string): string {
  const parsed = new URL(url);
  const lastPathPart = parsed.pathname.split("/").filter(Boolean).at(-1);
  const baseName = lastPathPart?.replace(/\.[a-z0-9]+$/i, "") || parsed.hostname || "video";
  const safeName = baseName.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "video";
  return `${safeName}-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`;
}

export function isLikelyDirectVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov|mkv)(?:[?#].*)?$/i.test(url);
}

export function isLikelyHlsUrl(url: string): boolean {
  return /\.m3u8(?:[?#].*)?$/i.test(url);
}

export function resourceKey(url: string, byteRange?: HlsByteRange): string {
  return byteRange ? `${url}#${byteRange.header}` : url;
}

function toVariant(attributes: AttributeMap, uri: string, playlistUrl: string): HlsVariant {
  const [width, height] = parseResolution(attributes.RESOLUTION);

  return {
    url: resolveHlsUrl(uri, playlistUrl),
    bandwidth: parseInteger(attributes.BANDWIDTH),
    averageBandwidth: parseInteger(attributes["AVERAGE-BANDWIDTH"]),
    width,
    height,
    codecs: attributes.CODECS,
    name: attributes.NAME
  };
}

function scoreVariant(variant: HlsVariant): number {
  const pixels = variant.width && variant.height ? variant.width * variant.height : 0;
  const bandwidth = variant.averageBandwidth || variant.bandwidth || 0;
  return pixels * 100_000_000 + bandwidth;
}

function parseAttributes(value: string): AttributeMap {
  const attributes: AttributeMap = {};
  let index = 0;

  while (index < value.length) {
    const equalsIndex = value.indexOf("=", index);
    if (equalsIndex === -1) {
      break;
    }

    const key = value.slice(index, equalsIndex).trim();
    index = equalsIndex + 1;

    let attributeValue = "";
    if (value[index] === "\"") {
      index += 1;
      const endQuoteIndex = value.indexOf("\"", index);
      attributeValue = endQuoteIndex === -1 ? value.slice(index) : value.slice(index, endQuoteIndex);
      index = endQuoteIndex === -1 ? value.length : endQuoteIndex + 1;
    } else {
      const commaIndex = value.indexOf(",", index);
      attributeValue = commaIndex === -1 ? value.slice(index) : value.slice(index, commaIndex);
      index = commaIndex === -1 ? value.length : commaIndex;
    }

    attributes[key] = attributeValue.trim();

    if (value[index] === ",") {
      index += 1;
    }
  }

  return attributes;
}

function parseByteRange(value: string, previousEnd: number): HlsByteRange {
  const [lengthValue, offsetValue] = splitFirst(value, "@");
  const length = Number.parseInt(lengthValue, 10);
  const explicitOffset = offsetValue ? Number.parseInt(offsetValue, 10) : undefined;
  const offset = explicitOffset ?? previousEnd + 1;
  const safeLength = Number.isFinite(length) && length > 0 ? length : 0;
  const safeOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0;
  const end = safeOffset + safeLength - 1;

  return {
    length: safeLength,
    offset: safeOffset,
    header: `bytes=${safeOffset}-${end}`
  };
}

function parseResolution(value: string | undefined): [number | undefined, number | undefined] {
  if (!value) {
    return [undefined, undefined];
  }

  const [widthValue, heightValue] = value.toLowerCase().split("x");
  return [parseInteger(widthValue), parseInteger(heightValue)];
}

function parseInteger(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function splitFirst(value: string, separator: string): [string, string] {
  const index = value.indexOf(separator);
  if (index === -1) {
    return [value, ""];
  }

  return [value.slice(0, index), value.slice(index + separator.length)];
}

function resolveHlsUrl(uri: string, playlistUrl: string): string {
  return new URL(uri, playlistUrl).toString();
}
