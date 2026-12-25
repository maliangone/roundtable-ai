import { CHAT } from "../../shared/chat.ts";
import type { ModelRunResult } from "../types.ts";
import type { Job } from "./worker.ts";

interface Entry {
  id: string;
  job: Job;
  title: string;
  ready: boolean;
  promise: Promise<ModelRunResult>;
}

// One active run only. Unlabelled jobs remain private to the exact-match cache.
export class Registry {
  private entries = new Map<string, Entry>();
  private serial = 0;
  remaining: number;
  constructor(quick: boolean) { this.remaining = quick ? CHAT.helpers : Infinity; }

  publish(job: Job, title: string, promise: Promise<ModelRunResult>) {
    if (!title) return;
    const id = "T" + ++this.serial;
    const entry = { id, job, title: title.slice(0, 60), ready: false, promise };
    this.entries.set(id, entry);
    if (this.entries.size > 8) this.entries.delete(this.entries.keys().next().value!);
    void promise.then(result => {
      if (result.text.trim()) entry.ready = true;
      else this.entries.delete(id);
    }, () => this.entries.delete(id));
  }

  visible(web: boolean) {
    return new Map([...this.entries].filter(([, t]) => web || t.job !== "search"));
  }
}
