import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ScoreOption } from "./score-options";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type Progress = { phase: string; detail?: string; progress?: number };
export type VideoLayout = "auto" | "single" | "double";
export type JobSource = {
  kind: "pdf" | "photos" | "video" | "video_file";
  name: string;
  mode?: string;
  url?: string;
  layout?: VideoLayout;
  startSeconds?: number;
  endSeconds?: number;
  sharpen?: boolean;
  omit?: ScoreOption[];
  files: number;
};
export const VIDEO_INPUT = "video-upload";
export const VIDEO_PAGES = "video-pages";
export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Job = {
  id: string;
  source: JobSource;
  ip: string;
  status: "queued" | "processing" | "completed" | "failed";
  step: Progress;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  attempts: number;
  result?: { name: string; warning?: string };
  error?: { code: string; message: string };
  subscription?: PushSubscription;
  pushAttempts?: number;
};

const MAX_PENDING = 12;
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const queuedStep = { phase: "queued", detail: "Fichiers reçus. En attente de traitement." };
const terminal = (job: Job) => job.status === "completed" || job.status === "failed";

async function flushFile(path: string, data: string | Uint8Array) {
  const file = await open(path, "w", 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function flushDirectory(path: string) {
  if (process.platform === "win32") return;
  const dir = await open(path, "r");
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

export class JobQueue {
  private readonly records = new Map<string, Job>();
  private readonly uploading = new Set<string>();
  private readonly notifying = new Set<string>();
  private readonly directory: string;

  constructor(
    private readonly dataDir: string,
    private readonly retentionMs: number,
    private readonly reserve: () => boolean,
    private readonly release: () => void,
    private readonly convert: (source: JobSource, inputDir: string, workDir: string, send: (step: Progress) => void) =>
      Promise<{ name: string; data: Uint8Array; warning?: string }>,
    private readonly notify: (subscription: PushSubscription, job: { id: string; status: "completed" | "failed" }) => Promise<boolean>,
  ) {
    this.directory = join(dataDir, "jobs");
  }

  private path(id: string) { return join(this.directory, id); }

  async log(id: string, ip: string, source: JobSource["kind"], status: "accepted" | "completed" | "failed") {
    const at = new Date().toISOString();
    const line = JSON.stringify({ at, id, ip, source, status });
    console.info(line);
    await appendFile(join(this.dataDir, `conversions-${at.slice(0, 10)}.ndjson`), line + "\n", { mode: 0o600 }).catch(console.error);
  }

  private async save(job: Job, dir = this.path(job.id)) {
    const draft = join(dir, "job.json.tmp");
    await flushFile(draft, JSON.stringify(job));
    await rename(draft, join(dir, "job.json"));
    await flushDirectory(dir);
  }

  async restore() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const item of await readdir(this.directory, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const dir = this.path(item.name);
      if (item.name.startsWith(".upload-")) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      if (!VALID_ID.test(item.name)) continue;
      const job: Job = JSON.parse(await readFile(join(dir, "job.json"), "utf8"));
      if (job.id !== item.name) throw new Error("Identifiant de conversion incohérent.");
      if (job.status === "processing") {
        if (job.attempts >= 3) {
          this.fail(job, "interrupted", "La conversion a été interrompue plusieurs fois.");
        } else {
          job.status = "queued";
          job.step = { ...queuedStep, detail: "Conversion remise en attente après le redémarrage du serveur." };
          job.updatedAt = Date.now();
        }
        await this.save(job);
      }
      if (terminal(job)) await this.cleanSources(job);
      this.records.set(job.id, job);
    }
    await this.expire();
    setInterval(() => {
      void this.expire().catch(console.error);
      for (const job of this.records.values()) this.scheduleNotification(job);
    }, 60_000).unref();
    for (const job of this.records.values()) this.scheduleNotification(job);
    this.kick();
  }

  private async expire() {
    for (const job of this.records.values()) {
      if (job.expiresAt && job.expiresAt <= Date.now() && !this.notifying.has(job.id)) {
        await rm(this.path(job.id), { recursive: true, force: true });
        this.records.delete(job.id);
      }
    }
    const oldest = new Date(Date.now() - this.retentionMs).toISOString().slice(0, 10);
    for (const entry of await readdir(this.dataDir)) {
      if (/^conversions-\d{4}-\d{2}-\d{2}\.ndjson$/.test(entry) && entry.slice(12, 22) < oldest) {
        await rm(join(this.dataDir, entry), { force: true });
      }
    }
  }

  find(id: string) {
    const job = this.records.get(id);
    if (!job || (job.expiresAt && job.expiresAt <= Date.now())) throw new ApiError(404, "not_found", "Conversion introuvable ou expirée.");
    return job;
  }

  view(job: Job) {
    const pages = terminal(job) && existsSync(join(this.path(job.id), VIDEO_PAGES));
    const url = `/api/v1/jobs/${job.id}/pages`;
    return {
      id: job.id, status: job.status, ...job.step,
      createdAt: new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString(),
      expiresAt: job.expiresAt ? new Date(job.expiresAt).toISOString() : undefined,
      filename: job.result?.name, warning: job.result?.warning, error: job.error,
      pages: pages ? { pdf: `${url}/pdf`, zip: `${url}/zip` } : undefined,
    };
  }

  async pagesFile(job: Job, format: string) {
    if (format !== "pdf" && format !== "zip") throw new ApiError(404, "not_found", "Format introuvable.");
    const file = Bun.file(join(this.path(job.id), VIDEO_PAGES, `pages.${format}`));
    if (!terminal(job) || !(await file.exists())) throw new ApiError(404, "pages_unavailable", "Les pages extraites ne sont pas disponibles.");
    return { file, format, name: (job.result?.name.replace(/\.mxl$/i, "") || job.source.name || "partition") + `-pages.${format}` };
  }

  resultFile(job: Job) {
    if (job.status !== "completed" || !job.result) throw new ApiError(409, "result_unavailable", "Le fichier MusicXML n’est pas disponible.");
    return { file: Bun.file(join(this.path(job.id), "result.mxl")), ...job.result };
  }

  async submit(req: Request, ip: string, read: () => Promise<{ source: JobSource; files: File[]; subscription?: PushSubscription }>) {
    const requestedId = req.headers.get("Idempotency-Key");
    if (requestedId !== null && !VALID_ID.test(requestedId)) {
      throw new ApiError(400, "invalid_job_key", "L’identifiant fourni doit être un UUID v4.");
    }
    const id = requestedId ?? randomUUID();
    if (this.records.has(id)) return this.find(id);
    if (this.uploading.has(id)) throw new ApiError(409, "upload_in_progress", "Cet envoi est déjà en cours.");
    const pending = Array.from(this.records.values()).filter(job => !terminal(job)).length;
    if (pending + this.uploading.size >= MAX_PENDING) throw new ApiError(503, "queue_full", "La file de conversion est pleine. Réessayez dans un instant.");

    this.uploading.add(id);
    let staging: string | undefined;
    try {
      const { source, files, subscription } = await read();
      req.signal.throwIfAborted();
      staging = await mkdtemp(join(this.directory, ".upload-"));
      const input = join(staging, "input");
      await mkdir(input, { mode: 0o700 });
      for (const [index, file] of files.entries()) {
        const name = source.kind === "pdf" ? "score.pdf" : source.kind === "video_file" ? VIDEO_INPUT : `photo-${index + 1}`;
        const path = join(input, name);
        await Bun.write(path, file);
        const handle = await open(path, "r+");
        try { await handle.sync(); } finally { await handle.close(); }
      }
      await flushDirectory(input);
      const now = Date.now();
      const job: Job = { id, ip, source, status: "queued", step: queuedStep,
        createdAt: now, updatedAt: now, attempts: 0, subscription };
      await this.save(job, staging);
      await rename(staging, this.path(id));
      staging = undefined;
      this.records.set(id, job);
      await flushDirectory(this.directory);
      await this.log(id, ip, source.kind, "accepted");
      return job;
    } finally {
      this.uploading.delete(id);
      if (staging) await rm(staging, { recursive: true, force: true });
      setImmediate(() => this.kick());
    }
  }

  kick() {
    const next = Array.from(this.records.values())
      .filter(job => job.status === "queued").sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!next || !this.reserve()) return;
    next.status = "processing";
    next.step = { phase: "prepare", detail: "Préparation des fichiers." };
    next.updatedAt = Date.now();
    next.attempts++;
    void this.run(next).catch(console.error).finally(() => {
      this.release();
      this.kick();
    });
  }

  private fail(job: Job, code: string, message: string) {
    job.status = "failed";
    job.error = { code, message };
    job.updatedAt = Date.now();
    job.expiresAt = job.updatedAt + this.retentionMs;
    job.step = { phase: "error", detail: message };
  }

  private async cleanSources(job: Job) {
    const dir = this.path(job.id);
    await rm(join(dir, "work"), { recursive: true, force: true });
    await rm(join(dir, "input"), { recursive: true, force: true });
    if (job.status === "failed") await rm(join(dir, "result.mxl"), { force: true });
  }

  private async run(job: Job) {
    const dir = this.path(job.id);
    const work = join(dir, "work");
    await this.save(job);
    let finished: Job;
    try {
      await rm(work, { recursive: true, force: true });
      await rm(join(dir, VIDEO_PAGES), { recursive: true, force: true });
      await mkdir(work, { mode: 0o700 });
      const result = await this.convert(job.source, join(dir, "input"), work, step => {
        job.step = step;
        job.updatedAt = Date.now();
      });
      await flushFile(join(dir, "result.mxl"), result.data);
      const now = Date.now();
      finished = { ...job, status: "completed", result: { name: result.name, warning: result.warning },
        step: { phase: "done", detail: "Partition prête.", progress: 1 },
        updatedAt: now, expiresAt: now + this.retentionMs };
    } catch (error) {
      finished = { ...job };
      if (error instanceof ApiError) this.fail(finished, error.code, error.message);
      else {
        console.error(error);
        this.fail(finished, "conversion_failed", "Le serveur n’a pas pu convertir cette partition.");
      }
    }
    await this.save(finished);
    Object.assign(job, finished);
    await this.cleanSources(job).catch(console.error);
    await this.log(job.id, job.ip, job.source.kind, job.status === "completed" ? "completed" : "failed");
    this.scheduleNotification(job);
  }

  private scheduleNotification(job: Job) {
    const { subscription, status } = job;
    if (!subscription || (status !== "completed" && status !== "failed") || this.notifying.has(job.id) ||
        (job.pushAttempts ?? 0) >= 3 || (job.expiresAt ?? 0) <= Date.now()) return;
    this.notifying.add(job.id);
    void this.notify(subscription, { id: job.id, status }).then(async sent => {
      job.pushAttempts = (job.pushAttempts ?? 0) + 1;
      if (sent || job.pushAttempts >= 3) delete job.subscription;
      await this.save(job);
    }).catch(console.error).finally(() => this.notifying.delete(job.id));
  }
}
