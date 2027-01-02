// The account of the online service: the core's `Account`, and the few steps the screens share.

import {
  Account,
  type AccountView,
  type CenterChoice,
} from "ait-client-core";
import { cleanup, context, openUrl, platform, signal } from "nsh";

/** The part of the core's account the screens use; a test provides a plain object. */
export type AccountPort = Pick<
  typeof Account,
  | "view"
  | "onChange"
  | "setCenter"
  | "beginLoopbackLogin"
  | "beginLogin"
  | "completeLogin"
  | "cancelLogin"
  | "logout"
  | "nodes"
  | "removeNode"
  | "request"
>;

export const AccountContext = context<AccountPort>(Account);

/** Where a phone's browser returns to; `nsh.json` claims the scheme. */
export const APP_REDIRECT = "ait://auth/callback";

export const LOGIN_PORTAL = "https://ait-login.authing.cn/u";

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The account now, following its changes for as long as the caller lives. */
export function useAccount(port: AccountPort): () => AccountView {
  const view = signal<AccountView>(port.view());
  if (typeof port.onChange === "function") {
    cleanup(port.onChange((next) => view.set(next)));
  }
  return () => view();
}

export const signedIn = (view: AccountView | null | undefined) => view?.userName != null;

async function openExternal(url: string): Promise<boolean> {
  try {
    return (await openUrl(url)).opened;
  } catch {
    return false;
  }
}

/** Starts the browser sign-in; the account's view tells how it ends. */
export async function signIn(port: AccountPort): Promise<void> {
  const loopback = platform.desktop && platform.os !== "web";
  const login = await (loopback ? port.beginLoopbackLogin() : port.beginLogin(APP_REDIRECT));
  if (!(await openExternal(login.url))) {
    port.cancelLogin();
    throw new Error("Could not open the system browser.");
  }
}

export interface AccountInfo {
  readonly loginName: string;
  /** `null`: no end date. */
  readonly expiresAt: string | null;
}

export async function accountInfo(port: AccountPort): Promise<AccountInfo> {
  const user = (await port.request("GET", "/v1/me", undefined)) as Record<string, unknown> | null;
  const loginName = [user?.email, user?.phone_number, user?.display_name].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  const expiresAt = user?.expires_at ?? null;
  if (!loginName || (expiresAt !== null && !Number.isFinite(Date.parse(String(expiresAt))))) {
    throw new Error("The service returned invalid account information.");
  }
  return { loginName, expiresAt: expiresAt === null ? null : String(expiresAt) };
}

/**
 * Deletes the account. Resolves `false` when the service asks for a confirmation in the browser;
 * the account stays signed in until the user confirms there.
 */
export async function deleteAccount(port: AccountPort): Promise<boolean> {
  const center = port.view().centerUrl;
  try {
    await port.request("DELETE", "/v1/me", undefined);
  } catch (error) {
    if ((error as { code?: string }).code !== "browser_confirmation_required" || !center) throw error;
    if (!(await openExternal(`${center}/v1/auth/delete/authorize`))) {
      throw new Error("Could not open the system browser.");
    }
    return false;
  }
  await port.logout();
  return true;
}

export function centerChoice(kind: string, url: string): CenterChoice {
  return kind === "custom" ? { kind: "custom", url: url.trim() } : ({ kind } as CenterChoice);
}
