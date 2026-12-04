import { decodeXml, encodeXml, MAX_ARCHIVE_BYTES, MAX_SCORE_BYTES, readScoreArchive, writeScoreArchive } from "/editor/archive.js";

const $ = id => document.getElementById(id);
const children = (parent, name) => Array.from(parent?.children ?? []).filter(node => node.localName === name);
const child = (parent, name) => children(parent, name)[0];
const text = (parent, name) => child(parent, name)?.textContent ?? "";
const serializer = new XMLSerializer();
const notes = { C: "Do", D: "Ré", E: "Mi", F: "Fa", G: "Sol", A: "La", B: "Si" };
let score, archive, name, kind, savedXml, editedXml;
let history = [];
let loading = 0;
let rendering = 0;

function message(value, error = false) {
  $("message").textContent = value;
  $("message").classList.toggle("error", error);
}

function parseXml(xml) {
  encodeXml(xml);
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  if (parsed.querySelector("parsererror") || !parsed.documentElement) throw new Error("Le document XML est mal formé.");
  return parsed;
}

function scoreType(doc) {
  const type = doc.documentElement.localName;
  if (type === "score-partwise" || type === "score-timewise") return "musicxml";
  if (type === "museScore" && child(doc.documentElement, "Score")) return "musescore";
  throw new Error("Le fichier ne contient pas une partition MusicXML ou MuseScore.");
}

function openScore(bytes, filename) {
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error("Fichier trop volumineux.");
  const zipped = bytes[0] === 80 && bytes[1] === 75;
  const native = /\.mscz$/i.test(filename);
  if (native && !zipped) throw new Error("Le fichier MSCZ est illisible.");
  if (!zipped && bytes.length > MAX_SCORE_BYTES) throw new Error("Fichier XML trop volumineux.");
  const opened = zipped ? readScoreArchive(bytes, native ? "mscz" : "mxl", parseXml) : null;
  const parsed = parseXml(opened?.xml ?? decodeXml(bytes));
  const type = scoreType(parsed);
  if (zipped && (type === "musescore") !== native) throw new Error("La partition ne correspond pas au format de l’archive.");
  score = parsed;
  archive = opened;
  kind = type;
  name = filename.replace(/\.[^.]+$/, "") || "partition";
  history = [];
  editedXml = savedXml = serializer.serializeToString(score);
  $("part").replaceChildren();
  $("measure").replaceChildren();
  $("note").replaceChildren();
  $("xml-panel").open = kind === "musescore";
  $("editing").hidden = false;
  refreshControls();
  message(`${filename} ouvert.`);
  if (kind === "musicxml") void preview();
}

function makeTag(parent, tag, content) {
  const qualified = parent.prefix ? `${parent.prefix}:${tag}` : tag;
  const node = score.createElementNS(parent.namespaceURI, qualified);
  node.textContent = content;
  return node;
}

function nativeTitle(root) {
  const body = child(root, "Score");
  const meta = children(body, "metaTag").find(node => node.getAttribute("name") === "workTitle");
  const display = children(body, "Staff").flatMap(staff =>
    Array.from(staff.children).filter(frame => ["VBox", "TBox", "HBox"].includes(frame.localName)))
    .flatMap(box => children(box, "Text")).find(node => text(node, "style").toLowerCase() === "title");
  return { body, meta, display: child(display, "text") };
}

function replaceTitleText(element, value) {
  const walker = score.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let first = true;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.data.trim()) continue;
    node.data = first ? value : "";
    first = false;
  }
  if (first) element.append(score.createTextNode(value));
}

function title() {
  const root = score.documentElement;
  if (kind === "musescore") {
    const { meta, display } = nativeTitle(root);
    return meta?.textContent || display?.textContent || "";
  }
  return text(child(root, "work"), "work-title") || text(root, "movement-title");
}

function refreshControls() {
  $("source-xml").value = editedXml;
  $("score-title").value = title();
  $("undo").disabled = history.length === 0;
  $("notation").hidden = kind !== "musicxml";
  $("export-soundslice").hidden = kind !== "musicxml";
  $("native-format").hidden = kind !== "musescore";
  $("format").textContent = kind === "musicxml" ? "Format de sortie : MusicXML (.musicxml)."
    : archive ? "Format de sortie : MuseScore (.mscz). Modifiez le titre ou la source MSCX."
      : "Format de sortie : MuseScore (.mscx). Modifiez le titre ou la source XML.";
  if (kind === "musicxml") refreshParts();
}

function remember(previous, next) {
  if (previous === next) return;
  history.push(previous);
  // Limite mémoire pour les partitions de grande taille.
  while (history.length > 10 || (history.length > 1 && history.reduce((size, xml) => size + xml.length, 0) > MAX_SCORE_BYTES)) history.shift();
  editedXml = next;
  refreshControls();
}

function requireAppliedSource() {
  if ($("source-xml").value !== editedXml) {
    throw new Error("Appliquez le XML modifié avant de continuer.");
  }
}

function selectOptions(element, options) {
  const selected = element.value;
  element.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
  if (options.some(([value]) => value === selected)) element.value = selected;
}

function refreshParts() {
  const root = score.documentElement;
  const definitions = children(child(root, "part-list"), "score-part");
  const present = root.localName === "score-partwise" ? children(root, "part")
    : children(root, "measure").flatMap(measure => children(measure, "part"));
  const ids = [...new Set(present.map(part => part.getAttribute("id") ?? ""))];
  selectOptions($("part"), ids.map((id, i) => {
    const part = definitions.find(node => node.getAttribute("id") === id);
    return [id, text(part, "part-name") || `Partie ${i + 1}`];
  }));
  refreshMeasures();
}

function measures() {
  const id = $("part").value;
  const root = score.documentElement;
  if (root.localName === "score-partwise") {
    const part = children(root, "part").find(node => (node.getAttribute("id") ?? "") === id);
    return children(part, "measure").map(measure => ({ measure, holder: measure }));
  }
  return children(root, "measure").map(measure => ({
    measure, holder: children(measure, "part").find(node => (node.getAttribute("id") ?? "") === id),
  }));
}

function refreshMeasures() {
  selectOptions($("measure"), measures().map(({ measure }, i) => [
    String(i), `Mesure ${measure.getAttribute("number") || i + 1}`,
  ]));
  refreshNotes();
}

function pitches() {
  const holder = measures()[Number($("measure").value)]?.holder;
  return children(holder, "note").flatMap(note => {
    const pitch = child(note, "pitch");
    return pitch ? [{ note, pitch }] : [];
  });
}

function refreshNotes() {
  selectOptions($("note"), pitches().map(({ pitch }, i) => {
    const step = text(pitch, "step");
    const alter = Number(text(pitch, "alter") || 0);
    return [String(i), `${i + 1}. ${notes[step] ?? step}${alter === 1 ? "♯" : alter === -1 ? "♭" : alter ? ` (${alter})` : ""} ${text(pitch, "octave")}`];
  }));
  refreshPitch();
}

function refreshPitch() {
  const pitch = pitches()[Number($("note").value)]?.pitch;
  $("pitch-form").hidden = !pitch;
  if (!pitch) return;
  $("step").value = text(pitch, "step");
  $("alter").value = text(pitch, "alter") || "0";
  $("octave").value = text(pitch, "octave");
}

async function preview() {
  const revision = ++rendering;
  $("preview-message").textContent = "Préparation de l’aperçu…";
  try {
    requireAppliedSource();
    const box = $("score");
    const stage = document.createElement("div");
    box.replaceChildren(stage);
    const view = score.cloneNode(true);
    for (const tag of ["credit-image", "image"]) {
      Array.from(view.getElementsByTagNameNS("*", tag)).forEach(image => image.remove());
    }
    const osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay(stage, { autoResize: false, drawingParameters: "compact" });
    await osmd.load(serializer.serializeToString(view));
    if (revision !== rendering) return;
    osmd.render();
    $("preview-message").textContent = "";
  } catch {
    if (revision === rendering) $("preview-message").textContent = "Aperçu indisponible pour cette partition.";
  }
}

function changed(previous) {
  remember(previous, serializer.serializeToString(score));
  message("Modification appliquée.");
  if (kind === "musicxml") void preview();
}

$("part").onchange = refreshMeasures;
$("measure").onchange = refreshNotes;
$("note").onchange = refreshPitch;
$("refresh-preview").onclick = () => void preview();

$("title-form").onsubmit = event => {
  event.preventDefault();
  try {
    requireAppliedSource();
    const root = score.documentElement;
    const previous = title();
    const value = $("score-title").value.trim();
    if (kind === "musescore") {
      const { body, meta, display } = nativeTitle(root);
      if (meta) meta.textContent = value;
      else {
        const node = makeTag(body, "metaTag", value);
        node.setAttribute("name", "workTitle");
        body.insertBefore(node, child(body, "Part") || child(body, "Staff") || null);
      }
      if (display) replaceTitleText(display, value);
    } else {
      const current = child(child(root, "work"), "work-title") || child(root, "movement-title");
      if (current) current.textContent = value;
      else root.insertBefore(makeTag(root, "movement-title", value), Array.from(root.children)
        .find(node => !["work", "movement-number"].includes(node.localName)) || null);
      for (const credit of children(root, "credit")) {
        if (!children(credit, "credit-type").some(type => type.textContent === "title")) continue;
        const label = child(credit, "credit-words");
        if (label?.textContent === previous) label.textContent = value;
      }
    }
    changed(editedXml);
  } catch (error) { message(error.message, true); }
};

$("pitch-form").onsubmit = event => {
  event.preventDefault();
  try {
    requireAppliedSource();
    const { note, pitch } = pitches()[Number($("note").value)];
    const step = $("step").value;
    const octave = Number($("octave").value);
    const alter = Number($("alter").value);
    if (!(step in notes) || !Number.isInteger(octave) || octave < 0 || octave > 9 || !Number.isFinite(alter)) {
      throw new Error("Vérifiez la note, l’altération et l’octave.");
    }
    const different = step !== text(pitch, "step") || octave !== Number(text(pitch, "octave"))
      || alter !== Number(text(pitch, "alter") || 0);
    child(pitch, "step").textContent = step;
    child(pitch, "octave").textContent = String(octave);
    const existing = child(pitch, "alter");
    if (alter && existing) existing.textContent = String(alter);
    else if (alter) pitch.insertBefore(makeTag(pitch, "alter", String(alter)), child(pitch, "octave"));
    else existing?.remove();
    if (different) child(note, "accidental")?.remove();
    changed(editedXml);
  } catch (error) { message(error.message, true); }
};

$("apply-xml").onclick = () => {
  try {
    const updated = parseXml($("source-xml").value);
    if (scoreType(updated) !== kind) throw new Error("Conservez le format de la partition ouverte.");
    score = updated;
    changed(editedXml);
    $("source-xml").value = editedXml;
  } catch (error) { message(error.message, true); }
};

$("undo").onclick = () => {
  if (!history.length) return;
  editedXml = history.pop();
  score = parseXml(editedXml);
  refreshControls();
  message("Dernière modification annulée.");
  if (kind === "musicxml") void preview();
};

function saveScore(destination) {
  try {
    requireAppliedSource();
    const compressed = kind === "musescore" && archive;
    const ext = kind === "musicxml" ? ".musicxml" : compressed ? ".mscz" : ".mscx";
    const bytes = compressed ? writeScoreArchive(archive, editedXml) : encodeXml(editedXml);
    const url = URL.createObjectURL(new Blob([bytes], { type: compressed ? "application/zip" : "application/xml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name + ext;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    savedXml = editedXml;
    if (destination) {
      const external = document.createElement("a");
      external.href = destination;
      external.target = "_blank";
      external.rel = "noopener noreferrer";
      external.click();
      message("Importez le fichier téléchargé dans votre bibliothèque.");
    } else message("Partition enregistrée.");
  } catch (error) { message(error.message, true); }
}

$("save-score").onclick = () => saveScore();
$("export-flat").onclick = () => saveScore("https://flat.io/my-library");
$("export-soundslice").onclick = () => saveScore("https://www.soundslice.com/");

$("score-file").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const request = ++loading;
  try {
    if (file.size > MAX_ARCHIVE_BYTES) throw new Error("Fichier trop volumineux.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (loading === request) openScore(bytes, file.name);
  } catch (error) { message(error.message, true); }
};

addEventListener("beforeunload", event => {
  if (score && (editedXml !== savedXml || $("source-xml").value !== editedXml)) {
    event.preventDefault();
    event.returnValue = "";
  }
});

const job = new URLSearchParams(location.search).get("job");
if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(job ?? "")) {
  const request = ++loading;
  message("Chargement de la partition convertie…");
  try {
    const response = await fetch(`/api/v1/jobs/${job}/result`);
    if (!response.ok) throw new Error("Résultat indisponible ou expiré.");
    const disposition = response.headers.get("content-disposition") ?? "";
    const filename = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (loading === request) openScore(bytes, filename ? decodeURIComponent(filename) : "partition.mxl");
  } catch (error) {
    if (loading === request) message(error.message, true);
  }
}
