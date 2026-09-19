export type GenerationQueueOptions = { maxConcurrent?: number; maxQueue?: number; queueTimeoutMs?: number };

export class AIQueueError extends Error {
  readonly code = 'AI_BUSY';
  constructor() { super('The AI server is busy. Please wait a moment and send your message again.'); }
}

type Waiting = { resolve: () => void; reject: (error: AIQueueError) => void; timer: ReturnType<typeof setTimeout> };

/** Process-wide FIFO capacity guard. Each task retains only its own closure and owner context. */
export class GenerationQueue {
  private active = 0;
  private readonly waiting: Waiting[] = [];
  private readonly maxConcurrent: number;
  private readonly maxQueue: number;
  private readonly queueTimeoutMs: number;
  constructor(options: GenerationQueueOptions = {}) {
    this.maxConcurrent = options.maxConcurrent ?? 1;
    this.maxQueue = options.maxQueue ?? 20;
    this.queueTimeoutMs = options.queueTimeoutMs ?? 45000;
    for (const [name, value, min, max] of [
      ['LLM_MAX_CONCURRENT', this.maxConcurrent, 1, 16],
      ['LLM_MAX_QUEUE', this.maxQueue, 0, 100],
      ['LLM_QUEUE_TIMEOUT_MS', this.queueTimeoutMs, 1, 60000],
    ] as const) if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active < this.maxConcurrent) this.active++;
    else {
      if (this.waiting.length >= this.maxQueue) throw new AIQueueError();
      await new Promise<void>((resolve, reject) => {
        const item: Waiting = { resolve, reject, timer: setTimeout(() => {
          const index = this.waiting.indexOf(item);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(new AIQueueError());
        }, this.queueTimeoutMs) };
        this.waiting.push(item);
      });
    }
    try { return await task(); }
    finally {
      const next = this.waiting.shift();
      if (next) { clearTimeout(next.timer); next.resolve(); }
      else this.active--;
    }
  }
}

export function queueOptionsFromEnv(env: Record<string, string | undefined>): GenerationQueueOptions {
  return {
    maxConcurrent: env.LLM_MAX_CONCURRENT ? Number(env.LLM_MAX_CONCURRENT) : undefined,
    maxQueue: env.LLM_MAX_QUEUE ? Number(env.LLM_MAX_QUEUE) : undefined,
    queueTimeoutMs: env.LLM_QUEUE_TIMEOUT_MS ? Number(env.LLM_QUEUE_TIMEOUT_MS) : undefined,
  };
}
