import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import page from "./index.html" with { type: "text" };
import favicon from "./favicon.svg" with { type: "text" };
import editorPage from "./editor.html" with { type: "text" };
import editorScript from "./editor.js" with { type: "text" };
import musescorePage from "./musescore.html" with { type: "text" };
import musescoreScript from "./musescore.js" with { type: "text" };
import fflateScript from "./node_modules/fflate/esm/browser.js" with { type: "text" };
import fflateLicense from "./node_modules/fflate/LICENSE" with { type: "text" };
import previewScript from "./node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js" with { type: "text" };
import previewLicense from "./node_modules/opensheetmusicdisplay/build/opensheetmusicdisplay.min.js.LICENSE.txt" with { type: "text" };
import { ApiError, JobQueue, VIDEO_INPUT, VIDEO_PAGES, type JobSource, type Progress } from "./jobs";
import { filterScore, scoreOptions, type ScoreOption } from "./score-options";
import { notify, pushPublicKey, readSubscription } from "./push";

const AUDIVERIS = process.env.AUDIVERIS ?? "/Applications/Audiveris.app/Contents/MacOS/Audiveris";
const OCR_LANGS = "eng+fra+deu+ita";
// Seuil de changement d'image (score « scene » de ffmpeg, 0..1) au-delà duquel on considère une tourne de page.
// Le curseur de lecture qui avance reste bien en dessous ; deux pages de partition différentes, au-dessus.
const PAGE_TURN = Number(process.env.PAGE_TURN ?? 0.02);
const MIN_DPI = 150; // résolution de scan en dessous de laquelle un conducteur est en général illisible
const MIN_HEIGHT = 1080; // résolution vidéo en dessous de laquelle un conducteur est en général illisible
const SCAN_PYTHON = process.env.SCAN_PYTHON ?? "python3";
const SCAN_SCRIPT = process.env.SCAN_SCRIPT ?? "/app/scan.py";
const BIBI_ORIGINS = new Set((process.env.BIBI_ORIGINS ?? "https://billiar.info").split(",").map(s => s.trim()));
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100_000_000;
const MAX_VIDEO_SECONDS = 3600;
const MUSESCORE_WEB_DIR = process.env.MUSESCORE_WEB_DIR || "./musescore-online";
const VIDEO_FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts";
const VIDEO_INPUT_OPTIONS = ["-protocol_whitelist", "file", "-format_whitelist", VIDEO_FORMATS];
const JOB_TIMEOUT = 10 * 60 * 1000;
const retentionHours = Number(process.env.MUSEOCR_RETENTION_HOURS ?? 168);
if (!Number.isFinite(retentionHours) || retentionHours < 1 || retentionHours > 8760) {
  throw new Error("MUSEOCR_RETENTION_HOURS doit être compris entre 1 et 8760.");
}
let working = false;

const STEPS: Record<string, string> = {
  LOAD: "Chargement de l'image", BINARY: "Binarisation", SCALE: "Mesure de l'échelle", GRID: "Détection des portées",
  HEADERS: "Clés, armures et chiffrages", STEM_SEEDS: "Repérage des hampes", BEAMS: "Ligatures", LEDGERS: "Lignes supplémentaires",
  HEADS: "Têtes de notes", STEMS: "Hampes", REDUCTION: "Nettoyage", CUE_BEAMS: "Petites notes", TEXTS: "Lecture des textes",
  MEASURES: "Mesures", CHORDS: "Accords", CURVES: "Liaisons", SYMBOLS: "Symboles", LINKS: "Liens entre symboles",
  RHYTHMS: "Rythmes", PAGE: "Assemblage de la page",
};
const STEP_IDS = Object.keys(STEPS);

type Send = (e: Progress) => void;

async function run(cmd: string[], signal: AbortSignal, onLine: (line: string) => void = () => {}, env?: Record<string, string>) {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", signal, env: { ...process.env, ...env } });
  const tail: string[] = [];
  const read = async (s: ReadableStream<Uint8Array>) => {
    let buf = "";
    for await (const chunk of s.pipeThrough(new TextDecoderStream())) {
      const lines = (buf + chunk).split(/\r?\n|\r/);
      buf = lines.pop() ?? "";
      for (const l of lines) {
        onLine(l);
        tail.push(l);
        if (tail.length > 30) tail.shift();
      }
    }
  };
  await Promise.all([read(p.stdout), read(p.stderr)]);
  const exitCode = await p.exited;
  if (exitCode !== 0) throw Object.assign(new Error(`${cmd[0].split("/").pop()} a échoué`), { log: tail.join("\n"), exitCode });
}

// Deux passes : Audiveris refuse d'exporter tout le livre si une seule page échoue (page de titre, page sans portées…).
// La 1re transcrit et enregistre le livre (.omr) en marquant ces pages invalides ; la 2e exporte depuis le .omr sans elles.
async function omr(pdf: string, dir: string, send: Send, signal: AbortSignal) {
  let pages = 1;
  let skipped = 0;
  const env = { XDG_CACHE_HOME: dir }; // logs d'Audiveris dans le dossier de travail, supprimés avec lui
  send({ phase: "omr", detail: "Démarrage d'Audiveris", progress: 0 });
  const transcribe = run([AUDIVERIS, "-batch", "-transcribe", "-output", dir, "-option", `org.audiveris.omr.text.Language.defaultSpecification=${OCR_LANGS}`, "--", pdf], signal, (l) => {
    const total = l.match(/\| (\d+) sheets? in /);
    if (total) pages = Number(total[1]);
    const step = l.match(/\[[^\]#]*(?:#(\d+))?\]\s+StepMonitoring\s+\d+\s+\| (\w+)/);
    if (step && STEPS[step[2]]) {
      const n = Number(step[1] ?? 1);
      const progress = ((n - 1) * STEP_IDS.length + STEP_IDS.indexOf(step[2]) + 1) / (pages * STEP_IDS.length);
      send({ phase: "omr", detail: `Page ${n}/${pages} · ${STEPS[step[2]]}`, progress: Math.max(0, Math.min(1, progress)) });
    }
    if (l.includes("flagged as invalid")) skipped++;
  }, env);
  const failure = await transcribe.then(() => null, (e) => e);
  if (signal.aborted) throw failure;
  const book = pdf.replace(/\.pdf$/, ".omr");
  if (!(await Bun.file(book).exists())) {
    throw failure ?? new Error("Audiveris n’a pas créé le fichier de transcription.");
  }

  send({ phase: "export", detail: "Écriture du MusicXML" });
  await run([AUDIVERIS, "-batch", "-export", "-output", dir, "--", book], signal, () => {}, env).catch((e) => {
    throw skipped >= pages ? Object.assign(new Error("Audiveris n'a trouvé de musique lisible sur aucune page."), { log: failure?.log }) : e;
  });
  // ponytail: un PDF à plusieurs mouvements donne score.mvt1.mxl, mvt2…; on ne garde que le premier
  const mxl = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith(".mxl")).sort()[0];
  if (!mxl) throw Object.assign(new Error("Audiveris n'a trouvé de musique lisible sur aucune page."), { log: failure?.log });
  const warning = skipped ? `${skipped} page${skipped > 1 ? "s" : ""} sur ${pages} illisible${skipped > 1 ? "s" : ""}, ignorée${skipped > 1 ? "s" : ""} (page de titre, image floue…).` : undefined;
  return { data: await Bun.file(join(dir, mxl)).bytes(), warning };
}

// Résolution des images d'un PDF scanné (la plus haute parmi les images de taille « page »), pour expliquer un échec.
async function scanDpi(pdf: string, signal: AbortSignal) {
  let dpi = 0;
  await run(["pdfimages", "-list", pdf], signal, (l) => {
    // page num type width height color comp bpc enc interp object ID x-ppi …
    const c = l.trim().split(/\s+/);
    if (c[2] === "image" && Number(c[4]) >= 500) dpi = Math.max(dpi, Number(c[12]) || 0);
  });
  return dpi;
}

async function downloadVideo(url: string, dir: string, send: Send, signal: AbortSignal) {
  send({ phase: "download", detail: "Connexion à YouTube", progress: 0 });
  let title = "Vidéo YouTube";
  let file = "";
  let tooLong = false;
  await run(
    ["yt-dlp", "-f", "bv*/b", "-S", "res,tbr", // la plus grande résolution, puis le plus fort débit (portées plus nettes)
      "--no-playlist", "--match-filter", `duration<=${MAX_VIDEO_SECONDS}`, "--newline", "--progress",
      "--no-simulate", "--print", "before_dl:TITLE %(title)s", "--print", "after_move:FILE %(filepath)s", "-o", join(dir, "video.%(ext)s"), "--", url],
    signal,
    (l) => {
      if (l.startsWith("TITLE ")) title = l.slice(6).trim() || title;
      if (l.startsWith("FILE ")) file = l.slice(5);
      if (l.includes("does not pass filter") && l.includes("duration")) tooLong = true;
      const pct = l.match(/^\[download\]\s+([\d.]+)%/);
      if (pct) send({ phase: "download", detail: title, progress: Number(pct[1]) / 100 });
    },
  ).catch(error => {
    signal.throwIfAborted();
    const log = String(error.log ?? error.message ?? "");
    const blocked = /confirm you[’']re not a bot|sign in to confirm your age|login required|private video|members.only/i.test(log);
    if (blocked) {
      throw new ApiError(422, "youtube_auth_required",
        "YouTube exige une connexion pour cette requête. Si vous avez le fichier vidéo, choisissez « Importer un fichier vidéo ».");
    }
    console.warn("Téléchargement YouTube impossible", log);
    throw new ApiError(422, "youtube_download_failed",
      "Le téléchargement YouTube a échoué. Vérifiez le lien ou importez le fichier vidéo.");
  });
  if (tooLong) throw new ApiError(422, "video_too_long", "La vidéo doit durer une heure maximum.");
  if (!file || dirname(resolve(file)) !== resolve(dir) || !basename(file).startsWith("video.") ||
      !(await Bun.file(file).exists())) {
    throw new ApiError(422, "youtube_download_failed", "YouTube n’a pas fourni de fichier vidéo. Vous pouvez importer le fichier directement.");
  }
  return { file, title };
}

async function probeVideo(file: string, signal: AbortSignal) {
  const lines: string[] = [];
  let metadata: { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
  try {
    await run(["ffprobe", "-v", "error", ...VIDEO_INPUT_OPTIONS, "-select_streams", "V:0",
      "-show_entries", "stream=width,height:format=duration", "-of", "json", file], signal, line => lines.push(line));
    metadata = JSON.parse(lines.join("\n"));
  } catch {
    signal.throwIfAborted();
    throw new ApiError(422, "invalid_video", "Vidéo illisible. Formats acceptés : MP4, MOV, M4V, WebM, MKV ou AVI.");
  }
  const video = metadata.streams?.[0];
  if (!video?.width || !video?.height) throw new ApiError(422, "invalid_video", "Le fichier ne contient aucune piste vidéo lisible.");
  const duration = Number(metadata.format?.duration);
  if (duration > MAX_VIDEO_SECONDS) throw new ApiError(422, "video_too_long", "La vidéo doit durer une heure maximum.");
  return { height: video.height, duration: Number.isFinite(duration) ? duration : undefined };
}

async function extractVideoPages(file: string, source: JobSource, duration: number | undefined, dir: string, send: Send, signal: AbortSignal) {
  const start = source.startSeconds ?? 0;
  const end = Math.min(source.endSeconds ?? MAX_VIDEO_SECONDS + 1, duration ?? Infinity);
  if (end <= start) throw new ApiError(422, "invalid_video_range", "La plage choisie ne contient aucune vidéo.");
  send({ phase: "frames", detail: "Recherche des tournes de page", progress: 0 });
  const samples: { t: number; score: number }[] = [];
  await run(["ffmpeg", "-hide_banner", "-nostats", "-ss", String(start), "-t", String(end - start), ...VIDEO_INPUT_OPTIONS, "-i", file, "-map", "0:V:0", "-an",
    "-vf", "fps=4:eof_action=pass,select='gte(scene,0)',metadata=print:file=-", "-f", "null", "-"], signal, (l) => {
    const t = l.match(/pts_time:([\d.]+)/);
    if (t) samples.push({ t: Number(t[1]), score: 0 });
    const s = l.match(/lavfi\.scene_score=([\d.]+)/);
    if (s && samples.length) samples[samples.length - 1].score = Number(s[1]);
  });
  if ((samples.at(-1)?.t ?? 0) > MAX_VIDEO_SECONDS) {
    throw new ApiError(422, "video_too_long", "La vidéo doit durer une heure maximum.");
  }
  const segments: number[][] = [[]];
  for (const s of samples) {
    if (s.score > PAGE_TURN) segments.push([]);
    segments[segments.length - 1].push(s.t);
  }
  // Exclut les transitions courtes au milieu, tout en conservant la dernière page même si elle défile vite.
  const times = segments.filter((s, i) => s.length >= 4 || (s.length > 0 && i === segments.length - 1))
    .map(s => start + s[Math.floor(s.length / 2)]).filter(t => t < end);
  if (!times.length) throw new ApiError(422, "no_video_pages", "Aucune page fixe trouvée dans la vidéo.");
  // ponytail: une vidéo à défilement continu n'a pas de page fixe ; il faudrait recoller les bandes
  if (times.length > 300) throw new ApiError(422, "too_many_video_pages", "Trop de changements d’image. Choisissez une vidéo qui affiche des pages fixes.");

  const pngs: string[] = [];
  let useCpu = false;
  for (const [i, t] of times.entries()) {
    // Retire les bandes noires. Seule la disposition double autorise une coupe au milieu.
    let crop = "";
    await run(["ffmpeg", "-hide_banner", "-ss", String(t), ...VIDEO_INPUT_OPTIONS, "-i", file, "-map", "0:V:0", "-frames:v", "1", "-vf", "cropdetect=limit=0.2:round=2:skip=0", "-f", "null", "-"], signal, (l) => {
      crop = l.match(/crop=\d+:\d+:\d+:\d+/)?.[0] ?? crop;
    });
    const [w, h] = crop.slice(5).split(":").map(Number);
    if (!w || !h) crop = "";
    const split = source.layout === "double";
    const halves = split ? ["crop=iw/2:ih:0:0", "crop=iw/2:ih:iw/2:0"] : [""];
    for (const half of halves) {
      const png = join(dir, `page-${String(pngs.length + 1).padStart(3, "0")}.png`);
      const scale = "scale=4000:4000:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1";
      const extract = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", String(t), ...VIDEO_INPUT_OPTIONS, "-i", file, "-map", "0:V:0", "-frames:v", "1"];
      if (source.sharpen) {
        const original = join(dir, "esrgan-input.png");
        const enhanced = join(dir, "esrgan-output.png");
        const limitInput = "scale='min(iw,2000)':'min(ih,2000)':force_original_aspect_ratio=decrease:force_divisible_by=2";
        const vf = [crop, half, limitInput].filter(Boolean).join(",");
        await run([...extract, "-y", "-vf", vf, original], signal);
        send({ phase: "frames", detail: `Real-ESRGAN : amélioration de la page ${pngs.length + 1}`, progress: i / times.length });
        const models = process.env.REALESRGAN_MODELS || "/opt/realesrgan/models";
        try {
          if (!useCpu) {
            await run([
              process.env.REALESRGAN_BIN || "/opt/realesrgan/realesrgan-ncnn-vulkan",
              "-i", original, "-o", enhanced, "-n", "realesr-animevideov3", "-s", "4",
              "-m", models, "-t", "256", "-j", "1:2:1",
            ], signal).catch(error => {
              signal.throwIfAborted();
              if (!/LLVM ERROR|invalid gpu device|vkCreateInstance failed/i.test(error.log ?? "")) throw error;
              console.warn("Real-ESRGAN : Vulkan indisponible, passage au calcul CPU.");
              useCpu = true;
            });
          }
          if (useCpu) {
            send({ phase: "frames", detail: `Real-ESRGAN sur le processeur : page ${pngs.length + 1}`, progress: i / times.length });
            await run([SCAN_PYTHON, "/app/upscale.py", original, enhanced, models], signal);
          }
          if (!(await Bun.file(enhanced).exists())) throw new Error("Real-ESRGAN n’a produit aucune image.");
        } catch (error) {
          signal.throwIfAborted();
          console.error("Real-ESRGAN :", error.message, error.log ?? "");
          throw new ApiError(422, "realesrgan_failed", "Real-ESRGAN a échoué. Consultez le journal du serveur ou relancez sans amélioration IA.");
        }
        await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", enhanced, "-frames:v", "1", "-vf", scale, "-dpi", "300", png], signal);
        await rm(enhanced);
        await rm(original);
      } else {
        const vf = [crop, half, scale].filter(Boolean).join(",");
        await run([...extract, "-vf", vf, "-dpi", "300", png], signal);
      }
      pngs.push(png);
    }
    send({ phase: "frames", detail: `${pngs.length} page${pngs.length > 1 ? "s" : ""} extraite${pngs.length > 1 ? "s" : ""}`, progress: (i + 1) / times.length });
  }
  const pdf = join(dir, "score.pdf");
  await run(["img2pdf", ...pngs, "-o", pdf], signal);
  return { pdf, pngs };
}

function youtube(raw: string) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return;
    const [type, segment] = u.pathname.split("/").filter(Boolean);
    let id: string | null | undefined;
    if (u.hostname === "youtu.be" || u.hostname === "www.youtu.be") id = type;
    else if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (type === "watch") id = u.searchParams.get("v");
      else if (["shorts", "live", "embed", "v"].includes(type)) id = segment;
    }
    // Seule l'URL canonique d'une vidéo est transmise au téléchargeur.
    if (id && /^[\w-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
  } catch {}
}

function outputName(name: string) {
  const safeName = Array.from(name.replace(/[^\p{L}\p{N} ._-]/gu, "_").trim()).slice(0, 100).join("");
  return `${safeName || "partition"}.mxl`;
}

async function inWorkDirectory<T>(job: (dir: string) => Promise<T>) {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "museocr-"));
    return await job(dir);
  } finally {
    try {
      if (dir) await rm(dir, { recursive: true, force: true });
    } finally {
      working = false;
      jobs.kick();
    }
  }
}

function stream(requestSignal: AbortSignal, ip: string, kind: JobSource["kind"], job: (dir: string, send: Send, signal: AbortSignal) => Promise<{ name: string; data: Uint8Array; warning?: string }>) {
  if (working) return new Response("Une conversion est en cours. Réessayez dans un instant.", { status: 503, headers: { "Retry-After": "30" } });
  working = true;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(JOB_TIMEOUT)]);
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(c) {
        const write = (e: object) => {
          try {
            c.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
          } catch {} // client parti
        };
        const id = randomUUID();
        try {
          await jobs.log(id, ip, kind, "accepted");
          const { name, data, warning } = await inWorkDirectory(dir => job(dir, write, signal));
          await jobs.log(id, ip, kind, "completed");
          write({ phase: "done", name: outputName(name), data: Buffer.from(data).toString("base64"), warning });
        } catch (e) {
          await jobs.log(id, ip, kind, "failed");
          if (!requestSignal.aborted) {
            console.error(e);
            write({ phase: "error", detail: signal.aborted ? "Le délai de conversion est dépassé." : (e as Error).message, log: (e as { log?: string }).log });
          }
        } finally {
          try {
            c.close();
          } catch {}
        }
      },
    }),
    { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } },
  );
}

function apiHeaders(req: Request) {
  const headers = new Headers({ "Cache-Control": "no-store", "Vary": "Origin" });
  const origin = req.headers.get("origin");
  const flatResult = origin === "https://flat.io" && /^\/api\/v1\/jobs\/[0-9a-f-]{36}\/result$/.test(new URL(req.url).pathname);
  if (origin && (BIBI_ORIGINS.has(origin) || flatResult)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

async function photoPdf(paths: string[], mode: string, dir: string, signal: AbortSignal, send: Send) {
  const input = join(dir, "score.pdf");
  let uncropped: number[] = [];
  try {
    await run([SCAN_PYTHON, SCAN_SCRIPT, "--output", input, "--mode", mode, ...paths], signal, line => {
      if (line.startsWith('{"uncropped":')) uncropped = JSON.parse(line).uncropped;
      if (line.startsWith('{"page":')) {
        const { page, total } = JSON.parse(line);
        send({ phase: "prepare", detail: `Redressement des photos · ${page}/${total}`, progress: page / total });
      }
    }, { PYTHONUTF8: "1" });
  } catch (error) {
    const failure = error as { exitCode?: number; log?: string };
    if (failure.exitCode === 2 && failure.log?.startsWith("Photo ")) {
      throw new ApiError(422, "invalid_photo", failure.log);
    }
    throw error;
  }
  return { input, warning: uncropped.length ? `Bords non détectés pour les pages ${uncropped.join(", ")}. Images conservées entières.` : "" };
}

type Peer = { requestIP(req: Request): { address: string } | null };

function clientIP(req: Request, server: Peer) {
  if (process.env.MUSEOCR_TRUST_PROXY === "1") {
    // Caddy reconstruit cet en-tête pour les clients externes. Le port Docker reste interne.
    const forwarded = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return server.requestIP(req)?.address ?? "unknown";
}

async function readSubmission(req: Request, allowVideo: boolean, allowPush: boolean) {
  const form = await req.formData().catch(() => { throw new ApiError(400, "invalid_body", "Envoyez les fichiers en multipart/form-data."); });
  const photos = form.getAll("photos");
  const pdf = form.get("pdf");
  const rawMode = form.get("mode") ?? "gray";
  const rawName = form.get("name");
  const name = typeof rawName === "string" ? rawName.trim().slice(0, 256) : "";
  const videoUrl = form.get("url");
  const uploadedVideo = form.get("video");
  const layout = form.get("layout") ?? "single";
  const omit = [...new Set(form.getAll("omit"))];
  if (omit.some(option => typeof option !== "string" || !Object.hasOwn(scoreOptions, option))) {
    throw new ApiError(400, "invalid_score_option", "Une des options de conversion est inconnue.");
  }
  const subscription = allowPush ? readSubscription(form.get("pushSubscription")) : undefined;
  if (rawMode !== "gray" && rawMode !== "bw") throw new ApiError(400, "invalid_mode", "Le mode doit être gray ou bw.");
  if (layout !== "auto" && layout !== "single" && layout !== "double") {
    throw new ApiError(400, "invalid_layout", "La disposition vidéo doit être auto, single ou double.");
  }
  let source: JobSource;
  let files: File[];
  if (allowVideo && videoUrl !== null && uploadedVideo === null && pdf === null && photos.length === 0) {
    const url = typeof videoUrl === "string" && youtube(videoUrl);
    if (!url) throw new ApiError(400, "invalid_url", "Lien YouTube attendu.");
    source = { kind: "video", name, url, layout, files: 0 };
    files = [];
  } else if (allowVideo && uploadedVideo instanceof File && form.getAll("video").length === 1 &&
      videoUrl === null && pdf === null && photos.length === 0) {
    if (!uploadedVideo.size) throw new ApiError(400, "empty_video", "Le fichier vidéo est vide.");
    if (uploadedVideo.size > MAX_VIDEO_BYTES) throw new ApiError(413, "video_too_large", "Le fichier vidéo est limité à 100 Mo.");
    source = { kind: "video_file", name: name || uploadedVideo.name.replace(/\.[^.]+$/, "").slice(0, 256), layout, files: 1 };
    files = [uploadedVideo];
  } else if (pdf instanceof File && photos.length === 0 && form.getAll("pdf").length === 1 && videoUrl === null && uploadedVideo === null) {
    if ((await pdf.slice(0, 5).text()) !== "%PDF-") throw new ApiError(400, "invalid_pdf", "Le fichier envoyé n’est pas un PDF.");
    source = { kind: "pdf", name: name || pdf.name.replace(/\.pdf$/i, "").slice(0, 256), files: 1 };
    files = [pdf];
  } else if (!pdf && videoUrl === null && uploadedVideo === null && photos.length && photos.length <= MAX_PHOTOS &&
      photos.every(photo => photo instanceof File)) {
    files = photos as File[];
    if (files.some(photo => photo.size > MAX_PHOTO_BYTES)) throw new ApiError(413, "photo_too_large", "Chaque photo est limitée à 12 Mio.");
    if (files.some(photo => !photo.size)) throw new ApiError(400, "empty_photo", "Une des photos est vide.");
    source = { kind: "photos", name: name || files[0].name.replace(/\.[^.]+$/, "").slice(0, 256), mode: rawMode, files: files.length };
  } else {
    const sources = allowVideo ? ", un fichier vidéo ou un lien YouTube" : "";
    throw new ApiError(400, "invalid_files", `Envoyez un PDF, de 1 à ${MAX_PHOTOS} photos${sources}.`);
  }
  if (source.kind === "video" || source.kind === "video_file") {
    const seconds = (field: string) => {
      const value = form.get(field);
      if (value === null || value === "") return undefined;
      if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value) || Number(value) > MAX_VIDEO_SECONDS) {
        throw new ApiError(400, "invalid_video_range", "Indiquez un temps en secondes entre 0 et 3600.");
      }
      return Number(value);
    };
    source.startSeconds = seconds("startSeconds");
    source.endSeconds = seconds("endSeconds");
    if (source.endSeconds !== undefined && source.endSeconds <= (source.startSeconds ?? 0)) {
      throw new ApiError(400, "invalid_video_range", "La fin doit être après le début.");
    }
    if (form.get("sharpen") === "true") source.sharpen = true;
  }
  if (omit.length) source.omit = omit as ScoreOption[];
  return { source, files, subscription };
}

async function convertVideo(source: JobSource, inputDir: string, dir: string, send: Send, signal: AbortSignal, keepPages = false) {
  const { file, title } = source.kind === "video_file"
    ? { file: join(inputDir, VIDEO_INPUT), title: "Vidéo" }
    : await downloadVideo(source.url!, dir, send, signal);
  const { height, duration } = await probeVideo(file, signal);
  const { pdf, pngs } = await extractVideoPages(file, source, duration, dir, send, signal);
  if (keepPages) {
    const pages = join(dir, VIDEO_PAGES);
    await mkdir(pages);
    await copyFile(pdf, join(pages, "pages.pdf"));
    await run(["zip", "-q", "-0", "-j", join(pages, "pages.zip"), ...pngs], signal);
    await rename(pages, join(dirname(dir), VIDEO_PAGES));
  }
  const lowRes = height < MIN_HEIGHT ? `Vidéo en ${height}p : le résultat peut être approximatif.` : "";
  const result = await omr(pdf, dir, send, signal).catch(e => {
    if (height < MIN_HEIGHT && !signal.aborted && e instanceof Error && e.message.includes("n'a trouvé de musique lisible"))
      throw new ApiError(422, "no_score", `Aucune page lisible dans cette vidéo en ${height}p. Essayez une vidéo plus nette, idéalement en ${MIN_HEIGHT}p ou plus.`);
    throw e;
  });
  return { ...result, name: source.name || title, warning: [lowRes, result.warning].filter(Boolean).join(" ") || undefined };
}

async function convertSource(source: JobSource, inputDir: string, dir: string, send: Send, signal: AbortSignal, keepVideoPages = false) {
  try {
    if (source.kind === "video" || source.kind === "video_file") {
      const result = await convertVideo(source, inputDir, dir, send, signal, keepVideoPages);
      return { ...result, data: filterScore(result.data, source.omit), name: outputName(result.name) };
    }
    const input = join(dir, "score.pdf");
    let warning = "";
    if (source.kind === "pdf") {
      await Bun.write(input, Bun.file(join(inputDir, "score.pdf")));
    } else {
      const paths = Array.from({ length: source.files }, (_, i) => join(inputDir, `photo-${i + 1}`));
      ({ warning } = await photoPdf(paths, source.mode ?? "gray", dir, signal, send));
    }
    signal.throwIfAborted();
    const score = await omr(input, dir, send, signal).catch(async e => {
      if (source.kind === "pdf" && !signal.aborted) {
        const dpi = await scanDpi(input, signal).catch(() => 0);
        if (dpi && dpi < MIN_DPI) throw new ApiError(422, "low_resolution", `PDF trop peu net (${dpi} dpi). Essayez un scan à 300 dpi.`);
      }
      throw e;
    });
    return { ...score, data: filterScore(score.data, source.omit),
      warning: [warning, score.warning].filter(Boolean).join(" ") || undefined, name: outputName(source.name) };
  } catch (error) {
    if (signal.aborted && signal.reason?.name === "TimeoutError") throw new ApiError(504, "timeout", "Le délai de conversion est dépassé.");
    if (error instanceof Error && error.message.includes("n'a trouvé de musique lisible")) throw new ApiError(422, "no_score", error.message);
    throw error;
  }
}

const jobs = new JobQueue(process.env.MUSEOCR_DATA_DIR || "./data", retentionHours * 3600_000,
  () => {
    if (working) return false;
    working = true;
    return true;
  },
  () => { working = false; },
  (source, input, work, send) => convertSource(source, input, work, send, AbortSignal.timeout(JOB_TIMEOUT), true),
  notify,
);
await jobs.restore();
const archiveScript = (await Bun.file("score-archive.js").text()).replace('from "fflate"', 'from "/editor/fflate.js"');

function apiResponse(req: Request, action: (headers: Headers) => Response | Promise<Response>) {
  const headers = apiHeaders(req);
  return Promise.resolve().then(() => action(headers)).catch(error => {
    if (!(error instanceof ApiError)) console.error(error);
    const failure = error instanceof ApiError ? error : new ApiError(500, "conversion_failed", "Le serveur n’a pas pu convertir cette partition.");
    if (failure.code === "queue_full" || failure.code === "busy") headers.set("Retry-After", "30");
    return Response.json({ error: { code: failure.code, message: failure.message } }, { status: failure.status, headers });
  });
}

function mxlResponse(headers: Headers, body: Blob | Uint8Array, name: string, warning?: string) {
  headers.set("Access-Control-Expose-Headers", "Content-Disposition, X-MuseOCR-Warning");
  headers.set("Content-Type", "application/vnd.recordare.musicxml");
  headers.set("Content-Disposition", `attachment; filename="partition.mxl"; filename*=UTF-8''${encodeURIComponent(name)}`);
  if (warning) headers.set("X-MuseOCR-Warning", encodeURIComponent(warning));
  return new Response(body, { headers });
}

function preflight(req: Request) {
  const headers = apiHeaders(req);
  if (!headers.has("Access-Control-Allow-Origin")) return new Response(null, { status: 403, headers });
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key");
  headers.set("Access-Control-Max-Age", "600");
  return new Response(null, { status: 204, headers });
}

function submitJob(req: Request, server: Peer) {
  return apiResponse(req, async headers => {
    const job = await jobs.submit(req, clientIP(req, server), () => readSubmission(req, true, true));
    const statusUrl = `/api/v1/jobs/${job.id}`;
    headers.set("Location", statusUrl);
    headers.set("Access-Control-Expose-Headers", "Location, Retry-After");
    return Response.json({ ...jobs.view(job), statusUrl, resultUrl: statusUrl + "/result" }, { status: 202, headers });
  });
}

function convertApi(req: Request, server: Peer) {
  return apiResponse(req, async headers => {
    if (working) throw new ApiError(503, "busy", "MuseOCR traite déjà une partition. Réessayez dans un instant.");
    working = true;
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(JOB_TIMEOUT)]);
    const id = randomUUID();
    const ip = clientIP(req, server);
    let kind: JobSource["kind"] | undefined;
    try {
      const result = await inWorkDirectory(async dir => {
        const { source, files } = await readSubmission(req, false, false);
        kind = source.kind;
        await jobs.log(id, ip, kind, "accepted");
        const input = join(dir, "input");
        await mkdir(input);
        for (const [index, file] of files.entries()) {
          const name = source.kind === "pdf" ? "score.pdf" : "photo-" + (index + 1);
          await Bun.write(join(input, name), file);
        }
        return convertSource(source, input, dir, () => {}, signal);
      });
      if (kind) await jobs.log(id, ip, kind, "completed");
      return mxlResponse(headers, result.data, result.name, result.warning);
    } catch (error) {
      if (kind) await jobs.log(id, ip, kind, "failed");
      throw error;
    }
  });
}

function jsAsset(source: string) {
  return new Response(source, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
}

const musescoreAssets = new Map([
  ["viewer.html", "text/html; charset=utf-8"],
  ["MuseScoreStudio.js", "text/javascript; charset=utf-8"],
  ["MuseScoreStudio.wasm", "application/wasm"],
  ["MuseAudio.js", "text/javascript; charset=utf-8"],
  ["sound/FluidR3Mono_GM.sf3", "application/octet-stream"],
  ["distr/config.js", "text/javascript; charset=utf-8"],
  ["distr/qtloader.js", "text/javascript; charset=utf-8"],
  ["distr/muimpl.js", "text/javascript; charset=utf-8"],
  ["distr/muapi.js", "text/javascript; charset=utf-8"],
  ["distr/audiodriver.js", "text/javascript; charset=utf-8"],
  ["distr/audioworker.js", "text/javascript; charset=utf-8"],
  ["distr/audio_worklet_processor.js", "text/javascript; charset=utf-8"],
  ["LICENSE.txt", "text/plain; charset=utf-8"],
]);

async function serveMuseScore(req: Request) {
  const path = new URL(req.url).pathname.slice("/musescore-assets/".length).split("/").filter(Boolean).join("/");
  const type = musescoreAssets.get(path);
  if (!type) return new Response("Fichier introuvable.", { status: 404 });
  const file = Bun.file(join(MUSESCORE_WEB_DIR, path), { type });
  if (!(await file.exists())) {
    if (path === "viewer.html") {
      return new Response('<!doctype html><meta charset="utf-8"><p data-musescore-unavailable>Fichiers de MuseScore Online indisponibles.</p>', {
        status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return new Response("Fichier introuvable.", { status: 404 });
  }
  const headers = new Headers({ "content-type": type, "cache-control": path === "viewer.html" ? "no-cache" : "public, max-age=3600" });
  if (path === "viewer.html") {
    // Les liaisons JavaScript générées par Emscripten utilisent new Function.
    headers.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    headers.set("Referrer-Policy", "no-referrer");
  }
  return new Response(file, { headers });
}

Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  maxRequestBodySize: 100 * 1024 * 1024,
  idleTimeout: 0, // l'OMR d'un conducteur dépasse largement le timeout par défaut
  routes: {
    "/": new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
    "/favicon.svg": new Response(favicon, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } }),
    "/musescore": new Response(musescorePage, { headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
    } }),
    "/musescore.js": jsAsset(musescoreScript),
    "/musescore-assets/*": { GET: serveMuseScore },
    "/editor": new Response(editorPage, { headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
    } }),
    "/editor.js": jsAsset(editorScript),
    "/editor/archive.js": jsAsset(archiveScript),
    "/editor/fflate.js": jsAsset(fflateScript),
    "/editor/preview.js": jsAsset(previewScript),
    "/editor/opensheetmusicdisplay.min.js.LICENSE.txt": new Response(previewLicense),
    "/editor/fflate.LICENSE.txt": new Response(fflateLicense),
    "/healthz": new Response("ok"),
    "/api/v1/convert": {
      POST: convertApi,
      OPTIONS: preflight,
    },
    "/api/v1/jobs": { POST: submitJob, OPTIONS: preflight },
    "/api/v1/jobs/:id": {
      GET(req) {
        return apiResponse(req, headers => Response.json(jobs.view(jobs.find(req.params.id)), { headers }));
      },
      OPTIONS: preflight,
    },
    "/api/v1/jobs/:id/result": {
      GET(req) {
        return apiResponse(req, headers => {
          const { file, name, warning } = jobs.resultFile(jobs.find(req.params.id));
          return mxlResponse(headers, file, name, warning);
        });
      },
      OPTIONS: preflight,
    },
    "/api/v1/jobs/:id/pages/:format": {
      GET(req) {
        return apiResponse(req, async headers => {
          const { file, format, name } = await jobs.pagesFile(jobs.find(req.params.id), req.params.format);
          headers.set("Content-Type", `application/${format}`);
          headers.set("Content-Disposition", `attachment; filename="pages.${format}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, character => "%" + character.charCodeAt(0).toString(16))}`);
          return new Response(file, { headers });
        });
      },
      OPTIONS: preflight,
    },
    "/api/v1/push": {
      GET(req) {
        return apiResponse(req, headers => Response.json({ publicKey: pushPublicKey }, { headers }));
      },
      OPTIONS: preflight,
    },
    "/convert": {
      async POST(req, server) {
        const form = await req.formData();
        const pdf = form.get("pdf");
        if (pdf instanceof File) {
          if ((await pdf.slice(0, 5).text()) !== "%PDF-") return new Response("Ce fichier n'est pas un PDF.", { status: 400 });
          return stream(req.signal, clientIP(req, server), "pdf", async (dir, send, signal) => {
            const input = join(dir, "score.pdf");
            await Bun.write(input, pdf);
            const result = await omr(input, dir, send, signal).catch(async (e) => {
              const dpi = signal.aborted ? 0 : await scanDpi(input, signal).catch(() => 0);
              if (dpi && dpi < MIN_DPI)
                throw Object.assign(new Error(`Aucune page lisible : ce PDF est un scan en basse résolution (${dpi} dpi), les lignes des portées y sont fondues. Il faut un PDF d'au moins 300 dpi, idéalement l'original de l'éditeur.`), { log: e.log });
              throw e;
            });
            return { name: pdf.name.replace(/\.pdf$/i, ""), ...result };
          });
        }
        const url = youtube(String(form.get("url") ?? ""));
        if (!url) return new Response("Lien YouTube attendu (https://www.youtube.com/… ou https://youtu.be/…).", { status: 400 });
        return stream(req.signal, clientIP(req, server), "video", (dir, send, signal) =>
          convertVideo({ kind: "video", name: "", url, files: 0 }, dir, dir, send, signal));
      },
    },
  },
});
console.log(`http://localhost:${process.env.PORT ?? 3000}`);
