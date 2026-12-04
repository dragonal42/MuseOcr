const $ = id => document.getElementById(id);
const frame = $("musescore");
const input = $("score-file");
const open = $("open-score");
const save = $("save-score");
const status = $("status");
const job = new URLSearchParams(location.search).get("job");
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const extensions = /\.(?:mscz|mscx|musicxml|xml|mxl)$/i;
const maxBytes = 64 * 1024 * 1024;
let api;

function message(text, error = false) {
  status.textContent = text;
  status.toggleAttribute("data-error", error);
}

async function waitForEditor() {
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    const candidate = frame.contentWindow?.muapi;
    if (candidate?.Module?.FS && typeof candidate.loadScoreData === "function") return candidate;
    if (frame.contentDocument?.querySelector("[data-musescore-unavailable]")) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("MuseScore Online n’a pas pu démarrer. Rechargez la page ou ouvrez l’éditeur léger.");
}

async function importFile(file) {
  if (!extensions.test(file.name)) throw new Error("Choisissez une partition MusicXML, MXL, MSCX ou MSCZ.");
  if (!file.size || file.size > maxBytes) throw new Error("Choisissez une partition de 64 Mio maximum.");
  message(`Ouverture de ${file.name}…`);
  const errorBanner = frame.contentDocument?.getElementById("import-error");
  const contents = new Uint8Array(await file.arrayBuffer());
  const until = Date.now() + 30_000;
  const module = api.Module;
  while (true) {
    errorBanner?.classList.remove("visible");
    let cancelled = false;
    const confirmDiscard = module.onConfirmDiscard;
    module.onConfirmDiscard = name => {
      cancelled = !window.confirm(`« ${name} » contient des modifications. Voulez-vous ouvrir le fichier sélectionné et les abandonner ?`);
      return !cancelled;
    };
    try { api.loadScoreData(contents, file.name); }
    finally { module.onConfirmDiscard = confirmDiscard; }
    if (cancelled) {
      message("Ouverture annulée. La partition actuelle reste ouverte.");
      return;
    }
    if (!errorBanner?.classList.contains("visible")) break;
    // Le module WebAssembly est disponible avant l'initialisation du projet Qt.
    if (!errorBanner.textContent.includes("Open project scenario is not available") || Date.now() >= until) {
      throw new Error("MuseScore Online n’a pas pu ouvrir cette partition.");
    }
    errorBanner.classList.remove("visible");
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  message(`Fichier chargé dans l’éditeur : ${file.name}.`);
}

async function openResult(id) {
  const response = await fetch(`/api/v1/jobs/${id}/result`, { cache: "no-store" });
  if (!response.ok) throw new Error("Le résultat de la conversion est indisponible ou a expiré.");
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const filename = encoded ? decodeURIComponent(encoded) : "partition.mxl";
  const blob = await response.blob();
  await importFile(new File([blob], filename, { type: blob.type }));
}

open.onclick = () => input.click();
input.onchange = async () => {
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  open.disabled = save.disabled = true;
  try { await importFile(file); }
  catch (error) { message(error.message, true); }
  finally { open.disabled = save.disabled = false; }
};

save.onclick = () => {
  try {
    const value = window.prompt("Nom de la partition MuseScore", "partition.mscz")?.trim();
    if (!value) return;
    const name = value.replace(/[\\/]/g, "_");
    api.saveScoreAs(/\.mscz$/i.test(name) ? name : `${name}.mscz`);
  } catch {
    message("L’enregistrement MuseScore a échoué. Utilisez le menu Fichier dans l’éditeur.", true);
  }
};

const hasJob = idPattern.test(job ?? "");
if (hasJob) $("open-light-editor").href = `/editor?job=${job}`;
try {
  api = await waitForEditor();
  if (hasJob) await openResult(job);
  else message("Ouvrez une partition ou créez-en une dans MuseScore Online.");
} catch (error) {
  message(error.message, true);
} finally {
  if (api) {
    open.disabled = false;
    save.disabled = false;
  }
}
