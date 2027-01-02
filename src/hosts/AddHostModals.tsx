import { computed, horizontalSizeClass, linkedSignal, platform, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  type HostProfile,
  type HostRuntimeSnapshot,
} from "@/contracts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  PasswordInput,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/ui";

import { AccountContext, useAccount } from "../settings/account";
import { AccountPanel } from "../settings/AccountPanel";

// ============================================================================
// Direct TCP URI <-> Form Bidirectional Helpers
// ============================================================================

export interface DirectTcpFormFields {
  readonly host: string;
  readonly port: string;
  readonly ssl: boolean;
  readonly password: string;
}

export function formatDirectTcpUri(fields: DirectTcpFormFields): string {
  const scheme = fields.ssl ? "tcps" : "tcp";
  const cleanHost = fields.host.trim() || "127.0.0.1";
  const cleanPort = fields.port.trim() || "7316";
  const auth = fields.password.trim()
    ? `:${encodeURIComponent(fields.password.trim())}@`
    : "";
  return `${scheme}://${auth}${cleanHost}:${cleanPort}`;
}

export function parseDirectTcpUri(
  raw: string,
): { ok: true; fields: DirectTcpFormFields } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a tcp:// or tcps:// connection URI." };
  }
  const match = /^(tcps?):\/\/(?:([^@]*)@)?(\[[^\]]+\]|[^:/?#]+)(?::(\d+))?(?:\/.*)?$/i.exec(
    trimmed,
  );
  if (!match) {
    return {
      ok: false,
      error: "Invalid URI format. Expected tcp://[password@]host:port or tcps://host:port.",
    };
  }
  const scheme = match[1]!.toLowerCase();
  const userInfo = match[2] ?? "";
  const host = match[3]!;
  const port = match[4] ?? "7316";
  const portNum = Number.parseInt(port, 10);
  if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: "Port must be between 1 and 65535." };
  }

  let password = "";
  if (userInfo) {
    const colonIdx = userInfo.indexOf(":");
    const rawPass = colonIdx >= 0 ? userInfo.slice(colonIdx + 1) : userInfo;
    try {
      password = decodeURIComponent(rawPass);
    } catch {
      password = rawPass;
    }
  }

  return {
    ok: true,
    fields: {
      host,
      port: String(portNum),
      ssl: scheme === "tcps",
      password,
    },
  };
}

export type SshUri =
  | {
      ok: true;
      /** `user@host`, or a host of the SSH configuration. */
      target: string;
      sshPort: number | undefined;
      /** 7316 when left out. */
      daemonPort: number | undefined;
    }
  | { ok: false; error: string };

/** `[ssh://][user@]host[:port][?daemonPort=n]`, as the original reads it. */
export function validateSshUri(raw: string): SshUri {
  const invalid = { ok: false, error: "Expected ssh://[user@]host[:port][?daemonPort=n]." } as const;
  const match =
    /^(?:ssh:\/\/)?((?:[^@:\s/?#]+@)?(?:\[[^\]\s]+\]|[^@:\s/?#[\]]+))(?::(\d+))?\/?(?:\?daemonPort=(\d+))?$/i.exec(
      raw.trim(),
    );
  if (!match || match[1]!.startsWith("-")) return invalid;
  const port = (text: string | undefined) => (text === undefined ? undefined : Number(text));
  const sshPort = port(match[2]);
  const daemonPort = port(match[3]);
  for (const one of [sshPort, daemonPort]) {
    if (one !== undefined && (one < 1 || one > 65535)) {
      return { ok: false, error: "A port must be between 1 and 65535." };
    }
  }
  return { ok: true, target: match[1]!.replace(/[[\]]/g, ""), sshPort, daemonPort };
}

// ============================================================================
// AddHostMethodModal
// ============================================================================

export type AddHostMethod = "direct-tcp" | "account-relay" | "remote-ssh";

export interface AddHostMethodModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialMethod?: AddHostMethod;
  readonly onHostAdded?: (host: HostProfile) => void;
}

/**
 * Unified modal for connecting a new Ait daemon host:
 * - Desktop: `<Dialog>`
 * - Mobile / Compact: `<Sheet>`
 * Supports Direct TCP (with bidirectional `tcp://` URI sync & connectivity probe),
 * Account Relay (`auto|cn|global|custom` + browser sign-in),
 * and Remote SSH (`platform.desktop` only).
 */
export function AddHostMethodModal(props: AddHostMethodModalProps) {
  const store = AitStoreContext();
  const account = useAccount(AccountContext());
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  // Starts on the method asked for, each time the dialog is opened or asked for another.
  const methodSig = linkedSignal(() => {
    void props.open;
    return props.initialMethod ?? "direct-tcp";
  });

  // --- Direct TCP state ---
  const tcpNameSig = signal("");
  const tcpHostSig = signal("127.0.0.1");
  const tcpPortSig = signal("7316");
  const tcpSslSig = signal(false);
  const tcpPasswordSig = signal("");
  const tcpUriSig = signal(
    formatDirectTcpUri({ host: "127.0.0.1", port: "7316", ssl: false, password: "" }),
  );
  const showAdvancedUriSig = signal(false);
  const tcpProbingSig = signal(false);
  const tcpErrorSig = signal<string | null>(null);
  const tcpProbeSuccessSig = signal<string | null>(null);

  const syncUriFromFields = () => {
    tcpUriSig.set(
      formatDirectTcpUri({
        host: tcpHostSig(),
        port: tcpPortSig(),
        ssl: tcpSslSig(),
        password: tcpPasswordSig(),
      }),
    );
  };

  const handleUriChange = (nextUri: string) => {
    tcpUriSig.set(nextUri);
    tcpProbeSuccessSig.set(null);
    const parsed = parseDirectTcpUri(nextUri);
    if (parsed.ok) {
      tcpHostSig.set(parsed.fields.host);
      tcpPortSig.set(parsed.fields.port);
      tcpSslSig.set(parsed.fields.ssl);
      tcpPasswordSig.set(parsed.fields.password);
      tcpErrorSig.set(null);
    } else {
      tcpErrorSig.set(parsed.error);
    }
  };

  const probeAndConnectDirectTcp = async () => {
    tcpErrorSig.set(null);
    tcpProbeSuccessSig.set(null);
    const host = tcpHostSig().trim();
    const port = Number.parseInt(tcpPortSig().trim(), 10);
    if (!host) {
      tcpErrorSig.set("Host address is required.");
      return;
    }
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      tcpErrorSig.set("Port must be a valid TCP port (1–65535).");
      return;
    }

    tcpProbingSig.set(true);
    try {
      const newHost: HostProfile = {
        id: "",
        name: tcpNameSig().trim() || `${host}:${port}`,
        isLocal: host === "127.0.0.1" || host === "localhost",
        preferredKind: "directTcp",
        endpoints: [
          {
            id: "",
            kind: "directTcp",
            label: `${host}:${port}`,
            host,
            port,
            tls: tcpSslSig(),
            token: tcpPasswordSig() || undefined,
          },
        ],
      };
      // Connecting is the probe: it fails for an address that does not answer.
      const id = await store.addHost(newHost);
      tcpProbeSuccessSig.set(`Connected to ${newHost.name}`);
      props.onHostAdded?.({ ...newHost, id });
      props.onOpenChange(false);
    } catch (error) {
      tcpErrorSig.set(error instanceof Error ? error.message : String(error));
    } finally {
      tcpProbingSig.set(false);
    }
  };

  // --- Remote SSH state (desktop only) ---
  const sshNameSig = signal("");
  const sshUriSig = signal("");
  const sshTokenSig = signal("");
  const sshErrorSig = signal<string | null>(null);
  const sshConnectingSig = signal(false);

  const connectRemoteSsh = () => {
    sshErrorSig.set(null);
    const parsed = validateSshUri(sshUriSig());
    if (!parsed.ok) {
      sshErrorSig.set(parsed.error);
      return;
    }
    const token = sshTokenSig().trim();
    if (token.length < 32 || token.length > 256) {
      sshErrorSig.set("Daemon password token must be between 32 and 256 characters.");
      return;
    }

    sshConnectingSig.set(true);
    const name = sshNameSig().trim() || parsed.target;
    const host: HostProfile = {
      id: "",
      name,
      isLocal: false,
      preferredKind: "remoteSsh",
      endpoints: [
        {
          id: "",
          kind: "remoteSsh",
          label: parsed.sshPort ? `${parsed.target}:${parsed.sshPort}` : parsed.target,
          uri: `ssh://${parsed.target}${parsed.daemonPort ? `?daemonPort=${parsed.daemonPort}` : ""}`,
          port: parsed.sshPort,
          token,
        },
      ],
    };
    store
      .addHost(host)
      .then((id) => {
        props.onHostAdded?.({ ...host, id });
        props.onOpenChange(false);
      })
      .catch((error: unknown) => sshErrorSig.set(error instanceof Error ? error.message : String(error)))
      .finally(() => sshConnectingSig.set(false));
  };

  const renderDirectTcpForm = () => (
    <View class="gap-4">
      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Display Name</Text>
        <Input
          size="sm"
          value={tcpNameSig()}
          placeholder="Office Mac Studio"
          onValueChange={(v) => tcpNameSig.set(v)}
        />
      </View>

      <View class="flex-row gap-3">
        <View class="flex-1 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Host</Text>
          <Input
            size="sm"
            value={tcpHostSig()}
            placeholder="127.0.0.1"
            onValueChange={(v) => {
              tcpHostSig.set(v);
              tcpErrorSig.set(null);
              syncUriFromFields();
            }}
          />
        </View>
        <View class="w-28 gap-1.5">
          <Text class="text-xs font-medium text-muted-foreground">Port</Text>
          <Input
            size="sm"
            testID="add-host-port"
            value={tcpPortSig()}
            placeholder="7316"
            onValueChange={(v) => {
              tcpPortSig.set(v);
              tcpErrorSig.set(null);
              syncUriFromFields();
            }}
          />
        </View>
      </View>

      <Checkbox
        checked={tcpSslSig()}
        onCheckedChange={(checked) => {
          tcpSslSig.set(checked);
          syncUriFromFields();
        }}
      >
        Use SSL / TLS
      </Checkbox>

      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Password</Text>
        <PasswordInput
          testID="add-host-password"
          size="sm"
          value={tcpPasswordSig()}
          placeholder="Optional"
          onValueChange={(v) => {
            tcpPasswordSig.set(v);
            syncUriFromFields();
          }}
        />
        <If when={account().credentialPersistenceUnavailable}>
          <Text class="text-xs text-warning">
            No system keyring: the password is kept only until the app closes.
          </Text>
        </If>
      </View>

      <View class="gap-2">
        <Button
          size="sm"
          variant="ghost"
          class="self-start px-0"
          onPress={() => showAdvancedUriSig.update((v) => !v)}
        >
          {showAdvancedUriSig() ? "▾ Hide URI" : "▸ Advanced tcp:// URI"}
        </Button>

        <If when={showAdvancedUriSig()}>
          <View class="gap-1.5 rounded-md bg-muted p-4">
            <Text class="text-xs font-medium text-muted-foreground">Connection URI</Text>
            <Input
              size="sm"
              value={tcpUriSig()}
              placeholder="tcp://127.0.0.1:7316"
              onValueChange={handleUriChange}
            />
          </View>
        </If>
      </View>

      <If when={tcpErrorSig()}>
        {(err) => (
          <View class="rounded-md border border-destructive bg-card p-2.5">
            <Text class="text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>

      <If when={tcpProbeSuccessSig()}>
        {(okMsg) => (
          <View class="rounded-md border border-success bg-card p-2.5">
            <Text class="text-xs text-success">{okMsg()}</Text>
          </View>
        )}
      </If>
    </View>
  );

  const renderAccountRelayForm = () => (
    <AccountPanel
      onSignedIn={() => props.onOpenChange(false)}
      onCancel={() => props.onOpenChange(false)}
    />
  );

  const renderRemoteSshForm = () => (
    <View class="gap-3.5">
      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Display Name (optional)</Text>
        <Input
          size="sm"
          value={sshNameSig()}
          accessibilityLabel="SSH display name"
          placeholder="Production DevBox"
          onValueChange={(v) => sshNameSig.set(v)}
        />
      </View>

      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">SSH Target</Text>
        <Input
          size="sm"
          value={sshUriSig()}
          accessibilityLabel="SSH host"
          placeholder="ssh://user@host"
          onValueChange={(v) => {
            sshUriSig.set(v);
            sshErrorSig.set(null);
          }}
        />
      </View>

      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">
          Daemon Password Token (32–256 chars)
        </Text>
        <PasswordInput
          size="sm"
          value={sshTokenSig()}
          accessibilityLabel="SSH daemon token"
          placeholder="Paste 32–256 character daemon token"
          onValueChange={(v) => {
            sshTokenSig.set(v);
            sshErrorSig.set(null);
          }}
        />
        <Text class="text-xs text-muted-foreground">
          {sshTokenSig().trim().length} / 32–256 characters
        </Text>
      </View>

      <If when={sshErrorSig()}>
        {(err) => (
          <View class="rounded-md border border-destructive bg-card p-2.5">
            <Text class="text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>
    </View>
  );

  const renderContent = () => (
    <View class="gap-4">
      <SegmentedControl
        size="sm"
        fill
        value={methodSig()}
        onValueChange={(val) => methodSig.set(val as AddHostMethod)}
      >
        <SegmentedControlItem value="direct-tcp">Direct TCP</SegmentedControlItem>
        <SegmentedControlItem value="account-relay">Account Relay</SegmentedControlItem>
        <If when={platform.desktop}>
          <SegmentedControlItem value="remote-ssh">Remote SSH</SegmentedControlItem>
        </If>
      </SegmentedControl>

      <If when={methodSig() === "direct-tcp"}>{renderDirectTcpForm()}</If>
      <If when={methodSig() === "account-relay"}>{renderAccountRelayForm()}</If>
      <If when={methodSig() === "remote-ssh" && platform.desktop}>{renderRemoteSshForm()}</If>
    </View>
  );

  const renderFooterActions = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button size="sm" variant="ghost" onPress={() => props.onOpenChange(false)}>
        Close
      </Button>
      <If when={methodSig() === "direct-tcp"}>
        <Button
          size="sm"
          pending={tcpProbingSig()}
          onPress={() => {
            void probeAndConnectDirectTcp();
          }}
        >
          Probe & Connect
        </Button>
      </If>
      <If when={methodSig() === "remote-ssh" && platform.desktop}>
        <Button size="sm" pending={sshConnectingSig()} onPress={connectRemoteSsh}>
          Connect via SSH
        </Button>
      </If>
    </View>
  );

  return (
    <If
      when={isCompact()}
      else={
        <Dialog open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
          <DialogContent width={500}>
            <DialogHeader>
              <DialogTitle>Add Host</DialogTitle>
              <DialogDescription>Direct TCP, Account Relay, or Remote SSH.</DialogDescription>
            </DialogHeader>
            {renderContent()}
            <DialogFooter>{renderFooterActions()}</DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
        <SheetContent side="bottom" detents={["large"]}>
          <SheetHeader>
            <SheetTitle>Add Host</SheetTitle>
            <SheetDescription>
              Connect to an Ait daemon over Direct TCP or Account Relay.
            </SheetDescription>
          </SheetHeader>
          <View class="px-4 py-2">{renderContent()}</View>
          <SheetFooter>{renderFooterActions()}</SheetFooter>
        </SheetContent>
      </Sheet>
    </If>
  );
}
