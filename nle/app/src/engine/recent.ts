import type { Project } from "../types";

export interface Recent {
  project: Project;
  projectPath: string | null;
  modified: number;
}
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("refilm-projects", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("recent");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}
export async function archive(project: Project, projectPath: string | null) {
  const db = await open();
  try {
    return await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("recent", "readwrite");
      const store = tx.objectStore("recent");
      store.put({ project, projectPath, modified: Date.now() }, project.id + "@" + (projectPath ?? ""));
      const req = store.getAll();
      req.onsuccess = () => {
        const rows: Recent[] = req.result;
        for (const old of rows.sort((a, b) => b.modified - a.modified).slice(12))
          store.delete(old.project.id + "@" + (old.projectPath ?? ""));
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function readRecent() {
  const db = await open();
  try {
    return await new Promise<Recent[]>((resolve, reject) => {
      const req = db.transaction("recent").objectStore("recent").getAll();
      req.onsuccess = () => resolve(req.result.sort((a, b) => b.modified - a.modified));
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}
