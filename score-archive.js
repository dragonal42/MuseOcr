import { unzipSync, zipSync } from "fflate";

const CONTAINER = "META-INF/container.xml";
export const MAX_SCORE_BYTES = 16 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

export function decodeXml(bytes) {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 256));
  const declared = prefix.match(/^\s*<\?xml\s+[^?]*?\bencoding\s*=\s*["']([\w.-]+)["']/i)?.[1];
  const encoding = (bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0) ? "utf-16le"
    : (bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60) ? "utf-16be" : declared ?? "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export function encodeXml(xml) {
  const utf8 = xml.replace(/^\s*<\?xml\s+[^?]*\?>/, declaration =>
    declaration.replace(/encoding\s*=\s*(["'])[^"']+\1/i, 'encoding="UTF-8"'));
  const bytes = new TextEncoder().encode(utf8);
  if (bytes.length > MAX_SCORE_BYTES) throw new Error("Partition XML trop volumineuse.");
  return bytes;
}

export function readScoreArchive(bytes, kind, parse) {
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error("Archive de partition trop volumineuse.");
  let total = 0;
  let count = 0;
  const names = new Set();
  const entries = unzipSync(bytes, { filter({ name, originalSize }) {
    if (++count > 2048 || (total += originalSize) > MAX_ARCHIVE_BYTES || names.has(name) ||
        name.length > 512 || name.includes("\\") || name.includes("\0") || name.startsWith("/") ||
        name.split("/").some(part => part === ".." || part === "__proto__" || part === "constructor")) {
      throw new Error("Archive de partition invalide ou trop volumineuse.");
    }
    names.add(name);
    if (name === CONTAINER && originalSize > 128 * 1024) throw new Error("Descripteur d’archive trop volumineux.");
    return true;
  } });
  const extension = kind === "mscz" ? /\.mscx$/i : /\.(?:musicxml|xml)$/i;
  let path;
  if (entries[CONTAINER]) {
    const manifest = parse(decodeXml(entries[CONTAINER]));
    const declared = Array.from(manifest.getElementsByTagNameNS("*", "rootfile"), root => root.getAttribute("full-path"))
      .filter(candidate => candidate && extension.test(candidate) && Object.hasOwn(entries, candidate));
    path = (kind === "mscz" ? declared.find(candidate => !candidate.includes("/")) : undefined) ?? declared[0];
  }
  if (!path) {
    const candidates = Object.keys(entries).filter(name => !name.startsWith("META-INF/") && extension.test(name));
    if (candidates.length === 1) [path] = candidates;
  }
  if (!path || entries[path].length > MAX_SCORE_BYTES) throw new Error("Partition introuvable ou trop volumineuse dans l’archive.");
  return { entries, path, xml: decodeXml(entries[path]) };
}

export function writeScoreArchive(archive, xml) {
  const { entries, path } = archive;
  const output = Object.create(null);
  if (entries.mimetype) output.mimetype = [entries.mimetype, { level: 0 }];
  for (const [name, bytes] of Object.entries(entries)) {
    if (name !== "mimetype") output[name] = name === path ? encodeXml(xml) : bytes;
  }
  return zipSync(output, { level: 3 });
}
