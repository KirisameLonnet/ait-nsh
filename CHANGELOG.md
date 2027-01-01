# Ait NSH changelog

## Unreleased

- macOS scroll-edge blur now uses a continuous two-pass shader in the edge band, keeping the center pixels untouched.
- The app no longer ships `aitd`. Without one it starts no daemon as it opens, reports no error, and
  takes over one that Ait Desktop or another program already runs.
- Opening a workspace opens tabs for its agents and its terminals instead of showing "No open tabs."
- The desktop sidebar is one sheet of material from the window's top to its bottom, with no divider lines;
  the list scrolls under the title bar and the footer and blurs into the window's edges. The footer shows
  Settings or the signed-in account (with Sign out), hosts and Add project. macOS has "Ait → Settings…".
- Unchanged workspaces no longer show "+0 −0", and long titles fade out on macOS instead of being cut.
- Task Board, History, Schedules and Bots open without a selected workspace; Bots lists the Bots of every
  workspace on every Host.
- The context ring in the composer opens the context window details. Models of a started CodexCloud agent are
  locked, and the Host picker in Settings says how each Host is connected.
- First native client foundation on NSH 0.12 for macOS, iOS, Windows, Linux, Android and Web. It
  connects to the unchanged `aitd` daemon, directly or through the Hub.
- System glass on recent macOS and iOS, and flat bordered surfaces on other platforms.
