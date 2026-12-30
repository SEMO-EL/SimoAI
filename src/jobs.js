import { randomUUID } from "node:crypto";

export class JobQueue {
  constructor(execute) {
    this.execute = execute;
    this.jobs = new Map();
    this.tail = Promise.resolve();
  }

  create(body) {
    this.prune();
    if ([...this.jobs.values()].filter((job) => ["queued", "running"].includes(job.status)).length >= 8) {
      throw Object.assign(new Error("The local queue is full. Wait for a request to finish."), { statusCode: 429 });
    }
    const job = { id: randomUUID(), status: "queued", stage: "Waiting for the local GPU", createdAt: Date.now(), updatedAt: Date.now(), steps: [], controller: new AbortController() };
    this.jobs.set(job.id, job);
    this.tail = this.tail.catch(() => {}).then(async () => {
      if (job.status === "cancelled") return;
      job.status = "running";
      const report = (stage, detail = {}) => {
        job.controller.signal.throwIfAborted();
        job.stage = stage;
        job.updatedAt = Date.now();
        Object.assign(job, detail);
        if (job.steps.at(-1) !== stage) job.steps.push(stage);
      };
      try {
        job.result = await this.execute(body, { signal: job.controller.signal, report });
        job.controller.signal.throwIfAborted();
        job.status = "complete";
        job.stage = "Complete";
      } catch (error) {
        job.status = job.controller.signal.aborted ? "cancelled" : "error";
        job.error = job.status === "cancelled" ? "Request stopped." : error.message;
        job.stage = job.status === "cancelled" ? "Stopped" : "Failed";
      } finally {
        job.updatedAt = Date.now();
      }
    });
    return this.view(job.id);
  }

  view(id) {
    const job = this.jobs.get(id);
    if (!job) throw Object.assign(new Error("This request is no longer available. The server may have restarted."), { statusCode: 404 });
    const { controller, ...value } = job;
    return value;
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return this.view(id);
    if (["queued", "running"].includes(job.status)) {
      job.controller.abort();
      job.status = "cancelled";
      job.stage = "Stopped";
      job.updatedAt = Date.now();
    }
    return this.view(id);
  }

  cancelAll() {
    for (const [id, job] of this.jobs) {
      if (["queued", "running"].includes(job.status)) this.cancel(id);
    }
  }

  prune() {
    for (const [id, job] of this.jobs) {
      if (!["running", "queued"].includes(job.status) && Date.now() - job.updatedAt > 60 * 60 * 1000) this.jobs.delete(id);
    }
  }
}
