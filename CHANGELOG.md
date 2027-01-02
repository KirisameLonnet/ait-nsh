# Ait NSH changelog

## Unreleased

- File links outside the workspace open, save and follow disk updates through the same Host. Host
  permissions and protected directories still apply.

- Chained draft and terminal replacements keep their tab position. Copies in other split panes stay
  open, and duplicate tabs within one pane keep the existing target's position.

- Planning and permissions have their own composer menu. Model choices show complete versions,
  and the narrow composer keeps the readable model name and Thinking visible.

- Quota reset times and the selected font name wrap fully in narrow windows and at larger text sizes.

- Long popovers scroll within the available window space. Menu actions and compact settings
  choices wrap at large text sizes.

- Session import can filter by provider and preview reasoning and task lists. Task cards keep approval
  actions together at smaller widths.

- Markdown tables use lighter headers, follow text size settings and scroll within the reading column.

- Exited terminals close reliably. Canceling a pane close keeps the pane zoomed, and drafts stay
  separate across hosts. Long conversations reuse cached history while a reply streams.
- Popup edges follow the menu color. Apple window backgrounds honor Reduce Transparency.

- Select, copy and quote text across messages, including messages outside the visible area.
- Workspace panels show a brief reconnecting message and keep the first row visible.

- File reads show the original line numbers. Short edits and writes take less space, and expanding a
  clipped file path shows the full path. Pull request checks align with the workspace title.

- New conversations show the selected provider's permission modes and send the chosen mode with the
  first message. Switching providers clears the previous permission choice.
- The model picker gives model names and versions their own line. Thinking options wrap on smaller
  screens. You can save a model preset and select it by source for a new or existing conversation.
- Automatic interface sizing compensates for dense Linux displays and respects system text scaling.
- Tabs, split panes and conversation details animate as they open and close.

- On Linux desktops running a Secret Service keyring (such as `gnome-keyring`), the app no longer hangs
  before opening its main window.
- Work details has four levels (Compact, Standard, Detailed, Verbose), for every conversation in Settings or for
  one from its tab's menu; the "Toggle detailed tool output" command is gone. Failed steps, approvals and
  questions show at every level.
- Errors and events show as cards that leave by themselves and stay in a notification center. The host's CPU,
  memory, network and disks show in a popover of the status bar.
- On macOS, menus, popovers and the pills over the composer let the conversation show through.
- A turn that ends at once no longer stays shown as running, reopening the app with a workspace selected
  no longer lands on an error screen, and on Linux clicking a workspace's or tab's title works again.
- macOS scroll-edge blur now uses a continuous two-pass shader in the edge band, keeping the center pixels untouched.
- The app no longer ships `aitd`. Without one it starts no daemon as it opens, reports no error, and
  takes over one that Ait Desktop or another program already runs.
- Opening a workspace opens tabs for its agents and its terminals instead of showing "No open tabs."
- On desktop and tablet, Settings is a full page as in the original client: its directory takes the sidebar's
  place, Back or Escape returns to the same tab, and saved settings tabs are dropped. Phones are unchanged.
- Icons are lucide's own drawings, the ones the original Ait client shows in the same places: Settings is a
  gear, and each tab shows the icon of its panel.
- The desktop sidebar is one sheet of material from the window's top to its bottom, with no divider lines;
  the list scrolls under the title bar and the footer and blurs into the window's edges. The footer shows
  Settings or the signed-in account (with Sign out), hosts and Add project. macOS has "Ait → Settings…".
- Unchanged workspaces no longer show "+0 −0", and long titles fade out on macOS instead of being cut.
- Online Service: Sign out sits beside the account name; Delete account stands alone at the bottom of the
  page and still asks twice.
- The built-in daemon card and switch show only where there is an `aitd` to run: this client release ships none.
- The switch knob is white on and off in light and dark.
- Dialogs, forms and menus use solid reading surfaces over scrolling content, new-tab actions show their icons,
  and the default dark theme gives the white on-switch knob at least 3:1 track contrast.
- The system accent colors primary buttons, on switches, focus rings and marks only, with white on it from 3:1
  contrast. Menu, list and picker rows highlight with a translucent wash, dark fields are no longer black
  boxes, and the Host picker's Add host row has an icon and the same height as the others.
- The first screen is the original's welcome: the Ait mark, Direct connection, Online Service, Remote SSH on
  desktops, Settings and the version.
- The Host in use follows the open workspace: a rebuilt or late Host list no longer sends new agents and
  terminals to another Host, and adding a Host leaves the open workspace where it is.
- Task Board, History, Schedules and Bots open without a selected workspace; Bots lists the Bots of every
  workspace on every Host.
- The context ring in the composer opens the context window details. Models of a started CodexCloud agent are
  locked, and the Host picker in Settings says how each Host is connected.
- First native client foundation on NSH 0.12 for macOS, iOS, Windows, Linux, Android and Web. It
  connects to the unchanged `aitd` daemon, directly or through the Hub.
- System glass on recent macOS and iOS, and flat bordered surfaces on other platforms.
