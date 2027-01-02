// The workspace header's "Open in editor" split button, after upstream
// `workspace/open-in-editor/button.tsx`. Only for a workspace on this machine.

import { computed, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { joinPath } from "@/panels/files/path";
import { Button, Menu, MenuContent, MenuItem, MenuTrigger, toast } from "@/ui";
import { CheckIcon, ChevronDownIcon } from "@/ui/icons";

import { DesktopOpenerContext } from "./opener";
import {
  openInTarget,
  preferredEditorId,
  resolvePreferredTarget,
  setPreferredEditorId,
} from "./preferred-editor";

export function OpenInEditorButton(props: { readonly filePath?: string }) {
  const store = AitStoreContext();
  const opener = DesktopOpenerContext();
  const workspace = computed(() => {
    const current = store.activeWorkspace();
    if (!current) return undefined;
    const local = store.hosts().some((host) => host.id === current.serverId && host.isLocal);
    return local && opener.isSupported() ? current : undefined;
  });
  const targets = computed(() => (workspace() ? opener.listTargets() : []));
  const preferred = computed(() => resolvePreferredTarget(targets(), preferredEditorId()));

  const open = (id: string) => {
    const current = workspace();
    if (!current) return;
    const file = props.filePath ? joinPath(current.path, props.filePath) : null;
    try {
      openInTarget(opener, id, current.path, file);
      setPreferredEditorId(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <If when={preferred()}>
      {(target) => (
        <View class="flex-row items-center">
          <Button size="sm" variant="ghost" onPress={() => open(target().id)}>
            {target().label}
          </Button>
          <Menu>
            <MenuTrigger
              variant="ghost"
              size="sm"
              icon={ChevronDownIcon}
              accessibilityLabel="Choose editor"
            />
            <MenuContent align="end">
              <Each of={targets()} key={(one) => one.id}>
                {(one) => (
                  <MenuItem
                    icon={one().id === target().id ? CheckIcon : undefined}
                    onSelect={() => open(one().id)}
                  >
                    {one().label}
                  </MenuItem>
                )}
              </Each>
            </MenuContent>
          </Menu>
        </View>
      )}
    </If>
  );
}
