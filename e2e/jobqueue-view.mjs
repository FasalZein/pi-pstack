// The reader's words for e2e/JobQueue.tla, with one phase for each stage of a job.
const words = { waiting: "Waiting for a worker", running: "Running", retrying: "Waiting to retry" };
export const state = (v) => `${words[v.stage]}, ${v.done} done`;
export const step = (action) =>
  ({ WorkerTakesAJob: "a worker takes the job", TheJobFails: "the job fails", TheQueueRetries: "the queue retries", TheJobFinishes: "the job finishes" })[action];
export const group = (v) => ({ waiting: "Waiting", running: "Running", retrying: "Retrying" })[v.stage];
export const colors = { Waiting: "blue", Running: "teal", Retrying: "orange" };
export const title = "Job queue";
export const rules = { FewerThanFifteen: "The queue finishes fewer than fifteen jobs." };
