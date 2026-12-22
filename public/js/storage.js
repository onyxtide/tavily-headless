// Past requests and their answers, in this browser only (IndexedDB).
//   runs     what the list shows: { id, tab, input, options, at, status, headline, details, tavily_id }
//   answers  { id, data, progress, error }, which can be megabytes

const KEEP = 60;
let database;

const settled = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function open() {
  database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open("tavily-headless", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("runs", { keyPath: "id" }).createIndex("at", "at");
      request.result.createObjectStore("answers", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

/** Runs `work(runs, answers)` and waits until everything is written. */
async function change(work) {
  const db = await open();
  const transaction = db.transaction(["runs", "answers"], "readwrite");
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
  work(transaction.objectStore("runs"), transaction.objectStore("answers"));
  return done;
}

const remove = (ids) =>
  change((runs, answers) => {
    for (const id of ids) {
      runs.delete(id);
      answers.delete(id);
    }
  });

/** All runs, newest first. */
export async function listRuns() {
  try {
    const db = await open();
    const runs = await settled(db.transaction("runs").objectStore("runs").index("at").getAll());
    return runs.reverse();
  } catch {
    return []; // some private windows have no storage
  }
}

export async function answerOf(id) {
  try {
    const db = await open();
    return await settled(db.transaction("answers").objectStore("answers").get(id));
  } catch {
    return undefined;
  }
}

/** Saves a run, with its answer once there is one, and drops the oldest ones. */
export async function saveRun(run, answer) {
  const write = () =>
    change((runs, answers) => {
      runs.put(run);
      if (answer) answers.put({ id: run.id, ...answer });
    });
  try {
    const old = (await listRuns()).filter(({ id }) => id !== run.id);
    if (old.length >= KEEP) await remove(old.slice(KEEP - 1).map(({ id }) => id));
    try {
      await write();
    } catch {
      // No room: make some, once.
      await remove(old.slice(old.length >> 1).map(({ id }) => id));
      await write();
    }
  } catch {
    // The answer is on the screen all the same.
  }
}

export const deleteRuns = (ids) => remove(ids).catch(() => {});
