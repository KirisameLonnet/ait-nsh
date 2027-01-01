# Ait NSH changelog

## Unreleased

- Online Service: Sign out sits beside the account name; Delete account stands alone at the bottom of the
  page and still asks twice.
- The built-in daemon card and switch show only where there is an `aitd` to run: this client release ships none.
- The switch knob is white on and off in light and dark.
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
