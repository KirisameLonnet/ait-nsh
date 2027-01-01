# Ait NSH changelog

## Unreleased

- The Host in use follows the open workspace: a rebuilt or late Host list no longer sends new agents and
  terminals to another Host, and adding a Host leaves the open workspace where it is.
- Task Board, History, Schedules and Bots open without a selected workspace; Bots lists the Bots of every
  workspace on every Host.
- The context ring in the composer opens the context window details. Models of a started CodexCloud agent are
  locked, and the Host picker in Settings says how each Host is connected.
- First native client foundation on NSH 0.12 for macOS, iOS, Windows, Linux, Android and Web. It
  connects to the unchanged `aitd` daemon, directly or through the Hub.
- System glass on recent macOS and iOS, and flat bordered surfaces on other platforms.
