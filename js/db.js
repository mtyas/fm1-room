// A small key-value store in IndexedDB: downloaded packages, each deck's saved flash,
// firmware files added from this computer, and the last good firmware lists.

let opening = null;
function open() {
  opening ??= new Promise((ok, fail) => {
    const r = indexedDB.open("fm1room", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  return opening;
}

async function run(mode, action) {
  const d = await open();
  return new Promise((ok, fail) => {
    const t = d.transaction("kv", mode);
    const request = action(t.objectStore("kv"));
    t.oncomplete = () => ok(request.result);
    t.onerror = t.onabort = () => fail(t.error);
  });
}

// A browser that refuses storage (private windows) still runs the room: reads find nothing.
export const db = {
  get: (key) => run("readonly", (s) => s.get(key)).catch(() => undefined),
  set: (key, value) => run("readwrite", (s) => s.put(value, key)).catch(() => undefined),
  del: (key) => run("readwrite", (s) => s.delete(key)).catch(() => undefined),
  keys: (prefix) => run("readonly", (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`))).catch(() => []),
};
