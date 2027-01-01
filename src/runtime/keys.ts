/** `key(serverId, id)` is what the UI ports carry as an id; only `src/runtime/` takes it apart. */
export function key(serverId: string, id: string): string {
  return `${serverId}/${id}`;
}

/** Splits a `key` of the core (`serverId/id`). */
export function splitKey(value: string): [serverId: string, id: string] {
  const at = value.indexOf("/");
  if (at < 1) throw new Error(`not a key: ${value}`);
  return [value.slice(0, at), value.slice(at + 1)];
}

/** The entity id of `value`, which may already be bare. */
export function bareId(value: string): string {
  return value.slice(value.indexOf("/") + 1);
}
