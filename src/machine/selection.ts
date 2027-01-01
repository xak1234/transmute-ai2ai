import { PEERS, otherPeer, type ChatSelection, type PeerId } from "../chats.ts";

// Merge each role against the latest stored pair, never a panel's stale copy.
export function mergeSelection(
  current: ChatSelection,
  patch: Partial<ChatSelection>,
  available: readonly { tabId: number }[],
): ChatSelection {
  const valid = (id: number | null | undefined): number | null =>
    typeof id === "number" && Number.isInteger(id) && available.some((tab) => tab.tabId === id) ? id : null;
  const selection: ChatSelection = { a: valid(current.a), b: valid(current.b) };
  const changed: PeerId[] = [];
  for (const peer of PEERS) {
    if (!Object.hasOwn(patch, peer)) continue;
    selection[peer] = valid(patch[peer]);
    changed.push(peer);
  }
  if (selection.a !== null && selection.a === selection.b) {
    if (changed.length === 1) {
      const peer = changed[0];
      const previous = valid(current[peer]);
      selection[otherPeer(peer)] = previous !== selection[peer] ? previous : null;
    } else selection.b = null;
  }
  return selection;
}
