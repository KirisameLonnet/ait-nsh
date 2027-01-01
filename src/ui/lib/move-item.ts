// The list write of a `ReorderEvent` (`ItemGroup` / `Listbox` `onReorder`).

/** Takes the item at `from` out and inserts it so it sits at `to` (the index after the take-out). */
export function moveItem<T>(list: readonly T[], from: number, to: number): readonly T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
