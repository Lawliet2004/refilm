// Every edit returns a freshly built project, from the Rust engine or from the
// browser's private working copy. Reusing the parts that did not change keeps
// object identity stable, so one trimmed clip redraws one clip.
type Tree = Record<string, unknown>;
const hasId = (v: unknown): v is { id: string } =>
  typeof v === "object" && v !== null && typeof (v as Tree).id === "string";

/** Returns `prev` when both are equal, otherwise `next` with its unchanged parts replaced by `prev`'s. */
export function share<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev;
  if (typeof prev !== "object" || typeof next !== "object" || !prev || !next) return next;
  if (Array.isArray(prev) !== Array.isArray(next)) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    // Rows move when a clip is inserted or removed, so match them by id.
    const byId = hasId(next[0]) ? new Map(prev.filter(hasId).map((item) => [item.id, item])) : null;
    let same = prev.length === next.length;
    for (let i = 0; i < next.length; i++) {
      next[i] = share(byId ? byId.get(next[i].id) : prev[i], next[i]);
      same &&= next[i] === prev[i];
    }
    return same ? prev : next;
  }
  const before = prev as Tree,
    after = next as Tree;
  const keys = Object.keys(after);
  let same = keys.length === Object.keys(before).length;
  for (const key of keys) {
    after[key] = share(before[key], after[key]);
    same &&= key in before && after[key] === before[key];
  }
  return same ? prev : next;
}
