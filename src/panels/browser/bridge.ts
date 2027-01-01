// The browser bridge extension: ways to a remote host's loopback, and agents' automation.

import { BrowserAutomation, BrowserBridge } from "ait-browser-bridge";

export type BridgePort = Pick<typeof BrowserBridge, "resolve" | "displayUrl" | "forward">;

let port: BridgePort = BrowserBridge;

export const bridgePort = (): BridgePort => port;

/** A test passes its own. */
export function setBridgePort(next: BridgePort): () => void {
  const previous = port;
  port = next;
  return () => {
    port = previous;
  };
}

export { BrowserAutomation };
