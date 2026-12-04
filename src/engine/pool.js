'use strict';
/**
 * Minimal fixed-size worker_threads pool.
 * - One task per worker at a time, FIFO queue for the rest.
 * - A crashed worker rejects its in-flight task and is replaced (pool self-heals).
 */
const { Worker } = require('worker_threads');
const path = require('path');

const WORKER_FILE = path.join(__dirname, 'worker.js');

class WorkerPool {
  constructor(size, workerData) {
    this.size = size;
    this.workerData = workerData;
    this.idle = [];
    this.queue = [];
    this.pending = new Map(); // worker -> { task, resolve, reject }
    this.nextId = 0;
    this.closed = false;
    for (let i = 0; i < size; i += 1) this.idle.push(this.spawn());
  }

  spawn() {
    const w = new Worker(WORKER_FILE, { workerData: this.workerData });
    w.on('message', (msg) => {
      const job = this.pending.get(w);
      this.pending.delete(w);
      if (job) job.resolve(msg.results);
      this.release(w);
    });
    w.on('error', (err) => {
      const job = this.pending.get(w);
      this.pending.delete(w);
      if (job) job.reject(err);
      if (!this.closed) this.release(this.spawn());
    });
    return w;
  }

  release(w) {
    const next = this.queue.shift();
    if (next) this.dispatch(w, next);
    else this.idle.push(w);
  }

  dispatch(w, job) {
    this.pending.set(w, job);
    w.postMessage(job.task);
  }

  /** @returns {Promise<Array>} results for the chunk, in input order */
  run(lines, firstLineNo) {
    return new Promise((resolve, reject) => {
      const job = { task: { id: this.nextId++, lines, firstLineNo }, resolve, reject };
      const w = this.idle.pop();
      if (w) this.dispatch(w, job);
      else this.queue.push(job);
    });
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.idle, ...this.pending.keys()].map((w) => w.terminate()));
  }
}

module.exports = { WorkerPool };
