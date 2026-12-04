import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { readScoreArchive, writeScoreArchive } from "./score-archive.js";

export const scoreOptions = {
  texts: ["words", "rehearsal", "credit-words", "other-direction"],
  lyrics: ["lyric"],
  accents: ["accent", "strong-accent", "soft-accent", "stress", "unstress"],
  slurs: ["slur"],
  ties: ["tie", "tied"],
  dynamics: ["dynamics", "wedge"],
  ornaments: ["ornaments"],
  chords: ["harmony"],
} as const;

export type ScoreOption = keyof typeof scoreOptions;

export function filterScore(data: Uint8Array, omitted?: ScoreOption[]) {
  if (!omitted?.length) return data;
  const parse = (xml: string) => new DOMParser({ onError(level, message) {
    if (level !== "warning") throw new Error(message);
  } }).parseFromString(xml, "application/xml");
  const archive = readScoreArchive(data, "mxl", parse);
  const doc = parse(archive.xml);
  const root = doc.documentElement?.localName;
  if (root !== "score-partwise" && root !== "score-timewise") throw new Error("Le résultat Audiveris ne contient pas de partition MusicXML.");

  const removed = new Set<string>(omitted.flatMap(option => [...scoreOptions[option]]));
  for (const element of Array.from(doc.getElementsByTagName("*"))) {
    const name = element.localName;
    if (removed.has(name)) element.parentNode?.removeChild(element);
    else if ((name === "sound" || name === "note") && omitted.includes("dynamics")) {
      element.removeAttribute("dynamics");
      if (name === "note") element.removeAttribute("end-dynamics");
    }
  }
  // Supprimer les conteneurs devenus vides, sans effacer un tempo ou une image de crédit.
  const wrappers = ["articulations", "notations", "direction-type", "direction"];
  for (const name of wrappers) {
    for (const element of Array.from(doc.getElementsByTagNameNS("*", name))) {
      const hasContent = Array.from(element.childNodes).some(child => child.nodeType === 1);
      if (!hasContent) element.parentNode?.removeChild(element);
    }
  }
  if (omitted.includes("texts")) {
    for (const credit of Array.from(doc.getElementsByTagNameNS("*", "credit"))) {
      const hasContent = Array.from(credit.childNodes).some(child => child.nodeType === 1 && child.nodeName !== "credit-type");
      if (!hasContent) credit.parentNode?.removeChild(credit);
    }
  }
  return writeScoreArchive(archive, new XMLSerializer().serializeToString(doc));
}
