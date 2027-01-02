// Run by `node scripts/e2e.mjs desktop`: the app keeps its own daemon in a temporary directory,
// and reaches another through a temporary `sshd`.

import { expect, open, test } from "nsh/test";

import env from "./env-desktop.generated";

test(
  "keeps the built-in daemon and reaches a host over SSH",
  async () => {
    const { token, remotePort } = env as { token: string; remotePort: number };
    // `scripts/e2e.mjs` acts on a line that starts with `@@`.
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 2400, platform: "linux" });
    const slow = { timeout: 40_000 };
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
        console.log(`step ok: ${name}`);
      } catch (error) {
        console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
        throw error;
      }
    };
    const shown = () => app.texts().join("\n");
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    const pid = () => shown().match(/Running · PID (\d+)/)?.[1];
    const running = async () => {
      await app.waitUntil(() => pid() !== undefined, slow);
      return pid()!;
    };
    // The button the next system alert is answered with.
    let answer = "";
    app.onDialog(() => answer);
    const confirm = async (action: string, trigger: string) => {
      answer = action;
      await app.press(trigger);
    };

    let first = "";
    await step("the app starts its daemon and shows it", async () => {
      await app.waitFor("This computer", slow);
      ask("seed-local");
      await app.waitFor("Local space", slow);
      await app.press("Local space");
      await app.press("label:Settings");
      await app.waitFor("Overview", slow);
      await app.press("Overview");
      first = await running();
      await see("Launched by this app");
      ask(`daemon-running ${first}`);
    });
    await step("the log is the daemon's own file", async () => {
      ask("mark-log");
      await app.press("View logs");
      // Read again until the line written after the app started is there.
      await app.waitUntil(() => {
        if (shown().includes("e2e-log-marker")) return true;
        return false;
      }, { timeout: 2_000 }).catch(async () => {
        await app.press("Hide logs");
        await app.press("View logs");
        await see("e2e-log-marker");
      });
      await app.press("Hide logs");
    });
    await step("stop ends the process", async () => {
      await confirm("Stop daemon", "label:Stop daemon");
      await see("Not running");
      ask(`daemon-gone ${first}`);
    });
    let second = "";
    await step("start runs another", async () => {
      await app.press("label:Start daemon");
      second = await running();
      expect(second).not.toBe(first);
      ask(`daemon-running ${second}`);
    });
    await step("restart replaces it", async () => {
      await confirm("Restart", "label:Restart daemon");
      await app.waitUntil(() => pid() !== undefined && pid() !== second, slow);
      ask(`daemon-gone ${second}`);
      ask(`daemon-running ${pid()}`);
    });

    const openSsh = async () => {
      // The Host picker of the settings.
      await app.press("role:combobox >> nth=0");
      await app.press("Add host");
      await app.waitFor("Remote SSH", slow);
      await app.press("Remote SSH");
    };
    const connect = async (target: string) => {
      await app.clear("label:SSH host");
      await app.type("label:SSH host", `${target}?daemonPort=${remotePort}`);
      await app.clear("label:SSH daemon token");
      await app.type("label:SSH daemon token", token);
      await app.press("Connect via SSH");
    };
    await step("an unknown host key is refused with ssh's words", async () => {
      await openSsh();
      await connect("e2e-unknown");
      await see("Host key verification failed");
    });
    await step("a refused key is told", async () => {
      await connect("e2e-denied");
      await see("Permission denied");
    });
    await step("the host is added over SSH", async () => {
      await connect("e2e-remote");
      // The settings follow the added host, which has no built-in daemon to show.
      await see("remoteSsh");
      // The dialog says it is connected before it leaves.
      await app.waitUntil(() => !app.shows("Connect via SSH") && !app.shows("Probe & Connect"), slow);
      expect(app.shows("label:Stop daemon")).toBe(false);
      await app.press("label:Back");
      await see("Remote space");
    });
    await step("a cut connection comes back", async () => {
      ask("drop-ssh");
      await see("Back over SSH");
    });
    await step("removing the host closes the tunnel", async () => {
      // With this computer's workspace open, the settings show this computer: choose the SSH
      // host in their picker, the first.
      await app.press("label:Settings");
      await app.waitFor("role:combobox >> nth=0", slow);
      await app.press("role:combobox >> nth=0");
      await app.waitFor("role:option >> nth=1", slow);
      await app.press("role:option >> nth=1");
      // The picker's list closes over the sections; a press before then lands on it.
      await app.waitUntil(() => !app.texts().includes("Add host"), slow);
      await app.press("Connections");
      await confirm("Remove Host", "Remove");
      // The workspaces are listed outside the settings.
      await app.press("label:Back");
      await see("Local space");
      await app.waitUntil(() => !shown().includes("Back over SSH"), slow);
      ask("ssh-closed");
    });
  },
  400_000,
);
