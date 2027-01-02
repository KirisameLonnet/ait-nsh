// The panel's text: the original's English strings (`i18n/resources/en/bots.ts`).

import { githubChannel } from "./copy-github";
import { notifications, tickets } from "./copy-tickets";

export const copy = {
  directory: {
    title: "Bots",
    description: "Hand chat messages to an agent. Each Bot belongs to one workspace and uses one model.",
    allHosts: "All hosts",
    hostFilter: "Filter by host",
    empty: "No Bots yet",
    emptyDescription: "Turn on Bot in Workspace settings.",
    active: "Active",
    directoryMissing: "Directory missing",
    open: "Open the Bot in {{workspace}}",
    openChat: "Open Bot chat",
    openWorkspace: "Open workspace",
    openSettings: "Bot settings",
    failed: "Workspaces that could not be checked: {{count}}",
    unreachable: "Hosts that could not be reached: {{count}}",
  },
  modeCapWarning:
    "Modes that let agents run commands also let them read this computer's Ait credentials and bypass the Bot's Ait limits. Allow them only for work you would let an agent do unattended.",
  terminalsWarning:
    "Terminals run commands on this computer, so they can read its Ait credentials and bypass the Bot's Ait limits. Enable them only for work you would let an agent do unattended.",
  noteNoAitTools: "This provider does not support Ait tool connections, so the Bot can only chat.",
  permissions: "Permissions",
  permissionsHint: "Permission changes take effect on the Bot's next turn.",
  groupObserve: "View agents, schedules and providers, and edit the notepad",
  sectionAutomation: "Workspaces and automation",
  modeCap: "Agents the Bot can start",
  agentEmpty: "The list is empty. Add a session configuration to let the Bot start an agent.",
  agentAdd: "Add agent",
  agentEdit: "Edit",
  agentRemove: "Remove",
  agentDuplicate: "This configuration is already listed.",
  agentUnavailable: "The model or permission mode is unavailable.",
  agentUpgrade: "Upgrade the Host to configure individual agents.",
  agentLegacy:
    "Legacy permissions allow any model from these providers. Adding the first configuration replaces all legacy permissions below.",
  agentClearLegacy: "Clear legacy permissions",
  modeNotAllowed: "Don't use",
  levelTitle: "What the Bot can do",
  level: {
    observe: "Observe",
    assistant: "Assistant",
    manager: "Manager",
    custom: "Custom",
  },
  levelSummary: {
    observe: "Answers questions about agents and schedules. Changes nothing.",
    assistant:
      "Starts and stops agents, prompts the ones it started, and manages schedules. Can't create worktrees, run scripts or use terminals.",
    manager:
      "Also prompts agents you started, creates worktrees in this project and runs workspace scripts. Terminals stay off.",
    custom: "Choose each permission below.",
  },
  channelAccess: {
    title: "Permissions",
    option: {
      same: "Same as Ait",
      observe: "View only",
      chat: "Chat only",
    },
    summary: {
      same: "Anyone who can message this account gets everything the Bot is allowed in Ait.",
      observe:
        "Senders can ask about agents, schedules and tickets; the Bot changes nothing for them.",
      chat: "Senders can only talk with the Bot; it uses no Ait tools for them.",
    },
  },
  manageScope: {
    off: "Off",
    bot: "Only agents the Bot started",
    all: "All agents",
  },
  alwaysAllowed: "Always on",
  highRisk: "High risk",
  commandRiskHint:
    "Runs commands on this computer, which can read Ait credentials and bypass the Bot's limits.",
  commandReachHint: "Also reaches agents you started yourself. They keep their own permissions.",
  unattendedModeHint: "Runs commands without asking, so these agents can bypass the Bot's limits.",
  agentModeFor: "Mode for {{provider}} agents",
  providerUnavailableHint: "Unavailable. Choose Don't use to remove it.",
  noProviders: "No provider is ready yet.",
  groupAgents: "Create, prompt and configure agents",
  groupCreateAgents: "Create agents",
  groupManageAgents: "Prompt and configure agents",
  groupCreateWorkspaces: "Create worktrees in this project",
  sectionAgents: "Agents",
  groupStop: "Cancel and stop agents",
  groupSchedules: "Create and manage schedules",
  groupScripts: "Run workspace scripts",
  groupTerminals: "Create and type into terminals",
  title: "Bot",
  settings: "Settings",
  provider: "Provider",
  model: "Model",
  mode: "Permission mode",
  thinking: "Reasoning",
  defaultOption: "Provider default",
  save: "Save",
  enable: "Enable Bot",
  setup: "Set up Bot",
  clearMemory: "Clear saved memory",
  notConfigured: "This workspace has no Bot yet. Only the host owner can set one up.",
  disabled: "Enable Experimental features in Settings → About to use Bots.",
  unsupported: "Update this host to use Bots.",
  disconnected: "Connect to this host to use Bots.",
  message: "Message",
  cancel: "Cancel turn",
  emptyChat: "Send a message to start a conversation.",
  conversation: "Conversation",
  conversationOwner: "Ait (you)",
  conversationOtherChannel: "Other channel",
  session: "Bot session",
  reset: "Reset conversation",
  resetSharedConfirm:
    "Reset the Bot conversation for all connected chats? Message history, memory and chat settings will be kept.",
  resetConfirm:
    "Reset this conversation? Existing messages will be kept and the latest Bot settings will take effect.",
  configurationHint: "Model changes take effect after you reset the Bot conversation.",
  memory: "Memory",
  saveMemory: "Save memory",
  memoryConflict: "The memory changed elsewhere. Reload it before saving again.",
  resumeToEdit: "Resume the Bot to make changes.",
  reload: "Reload",
  remove: "Remove Bot",
  removeConfirm:
    "Remove this Bot? Its conversation history will no longer be visible, its memory is kept, and Telegram and Feishu connections will be disconnected.",
  paused: "Paused",
  directoryMissing:
    "The workspace directory is missing, so the Bot is paused. Restore the directory, then resume.",
  requestFailed: "Request failed",
  tooLong: "Messages must be at most 16 KiB.",
  tooManyPictures: "A message can carry at most 8 pictures. Remove some and send again.",
  picturesTooLarge:
    "Each picture must be at most 10 MiB and 80 megapixels, and all of them together at most 40 MiB. Send smaller or fewer pictures.",
  picturesOnly: "Bots accept only pictures.",
  memoryTooLong: "Memory must be at most 32 KiB.",
  channels: "Channels",
  githubChannel,
  addChannel: "Add channel",
  channelType: "Channel type",
  telegram: "Telegram",
  feishu: "Feishu",
  lark: "Lark",
  tokenRef: "Bot token reference",
  secretRef: "App secret reference",
  appId: "App ID",
  allowGroups: "Allow group chats",
  channelRefHint:
    "Credentials come from environment variables of the process that starts the daemon. Enter only the variable reference, such as env:AIT_SERVER_CREDENTIAL_TELEGRAM.",
  receptionOff: "Off",
  receptionMentions: "Mentions only",
  receptionAll: "All messages",
  receptionDirect: "On",
  chatReception: "Chat reception",
  chatReceptionHint:
    "Each chat has its own reception settings. Chats connected to this Bot share its conversation.",
  noExternalChats: "Chats appear here when the platform first delivers a message.",
  groupChat: "Group chat",
  directChat: "Direct message",
  listenAllPermissions:
    "Requires {{platform}} permission to receive group messages from users and bots.",
  noReplyNeeded: "No reply needed.",
  channelEnabled: "Enabled",
  channelConnected: "Connected",
  channelIdle: "Idle",
  feishuScanHint:
    "Scan a QR code with the Feishu app to create and connect a Bot. Configure message reception for each chat in Settings.",
  feishuScanStart: "Show QR code",
  feishuScanWaiting:
    "Scan this code with the Feishu app and approve the new bot. Keep this page open until it finishes.",
  feishuScanOpen: "Open in Feishu",
  feishuScanQrLabel: "Feishu setup QR code",
  feishuScanRetry: "Try again",
  feishuScanDenied: "The request was declined in Feishu.",
  feishuScanExpired: "This QR code expired. Start again for a new one.",
  feishuScanLark:
    "This QR setup is for Feishu. For a Lark account, select Lark and enter the app credentials manually.",
  feishuScanUnavailable:
    "Could not finish setup with Feishu. Try again, or enter the credentials manually.",
  feishuManualEntry: "Enter credentials manually",
  feishuScanInstead: "Scan a QR code instead",
  feishuAppSecret: "App Secret",
  feishuAppSecretHint:
    "Paste the App Secret. Ait stores it privately on this host and checks it with {{platform}}. An env:AIT_SERVER_CREDENTIAL_* reference also works.",
  feishuManualStep1: "Create a custom app at {{developerUrl}} and turn on the Bot capability.",
  feishuManualStep2:
    "Under Permissions, add im:message:send_as_bot, im:message.p2p_msg:readonly, im:message.group_at_msg.include_bot:readonly, im:message.group_msg.include_bot:read.",
  feishuManualStep3: "Copy the App ID and App Secret here, then add the channel.",
  feishuManualStep4:
    "Then, under Events & Callbacks in {{platform}}, choose Long Connection and subscribe to im.message.receive_v1. {{platform}} can only save this once the channel is connected.",
  feishuManualStep5: "Publish a version of the app so people can message the bot.",
  telegramGuideStep1: "Scan this code or use the button to open BotFather in Telegram.",
  telegramGuideStep2: "Send /newbot, then choose a name and a username ending in bot.",
  telegramGuideStep3: "Copy the token BotFather sends and paste it below.",
  telegramBotFatherOpen: "Open BotFather",
  telegramBotFatherQrLabel: "QR code that opens BotFather",
  telegramToken: "Bot token",
  telegramTokenHint: "Ait checks the token with Telegram and stores it privately on this host.",
  telegramContinue: "Continue",
  telegramPairWaiting:
    "Scan this code or open the link, then tap Start in the chat with @{{bot}} to finish connecting. Keep this page open until it finishes.",
  telegramPairOpen: "Open in Telegram",
  telegramPairQrLabel: "QR code that opens your new bot",
  telegramInvalidToken: "Telegram rejected this token. Copy it from BotFather again.",
  telegramAlreadyConnected:
    "This bot is already connected to a channel on this host. Delete that channel first, or create a new bot.",
  telegramWebhookConflict:
    "This bot has a webhook set. Remove it with deleteWebhook, then try again.",
  telegramPollingConflict:
    "Another program is receiving this bot's messages. Stop it, then try again.",
  telegramExpired: "This link expired. Continue again for a new one.",
  telegramUnavailable: "Could not reach Telegram. Check this host's connection, then try again.",
  telegramUseEnvironment: "Use an environment variable instead",
  telegramUseGuided: "Use guided setup instead",
  weixin: "WeChat",
  qq: "QQ",
  weixinScanHint:
    "Scan a QR code with WeChat to connect a bot. Only you can message it, in private chats.",
  weixinScanWaiting:
    "Scan this code with WeChat and confirm on your phone. Keep this page open until it finishes.",
  weixinScanOpen: "Open in WeChat",
  weixinScanQrLabel: "WeChat setup QR code",
  weixinScanUnavailable: "Could not finish setup with WeChat. Try again.",
  qqScanHint:
    "Scan a QR code with QQ. QQ creates a bot for you and Ait connects it, and only you can message it until you change that.",
  qqScanWaiting:
    "Scan this code with QQ and approve the new bot. Keep this page open until it finishes.",
  qqScanOpen: "Open in QQ",
  qqScanQrLabel: "QQ setup QR code",
  qqScanUnavailable:
    "Could not finish setup with QQ. Try again, or enter the credentials manually.",
  scanAlreadyConnected:
    "This bot is already connected to a channel on this host. Delete that channel, then try again.",
  qqManualStep1: "Create a bot at q.qq.com and copy its App ID and App Secret here.",
  qqManualStep2:
    "After connecting, anyone can message the bot privately. Turn on group chats to receive group messages.",
  qqAppSecretHint: "Ait checks the App Secret with QQ and stores it privately on this host.",
  imessage: "iMessage",
  webhook: "Webhook",
  webhookHint:
    "Ait Hub creates an HTTPS address and secret for this Bot. Any system that can send an HTTP request can use them to message the Bot, and read its reply.",
  webhookCreate: "Create webhook",
  webhookUrl: "Address",
  webhookSecret: "Secret",
  webhookSecretOnce:
    "The secret is shown only this once. Copy it now; if you lose it, create a new one.",
  webhookExample: "Example",
  webhookExampleHint:
    "The call answers with a status address. Request it with the same secret (add ?wait=30 to wait for the reply), or include callback_url in the call to have the reply posted there. Calls with the same thread continue one conversation.",
  webhookCopy: "Copy",
  webhookCopied: "Copied",
  webhookDone: "Done",
  webhookRotate: "Create new secret",
  webhookRotateConfirm:
    "The current secret stops working at once. Callers that use it need the new one.",
  webhookCenterOffline:
    "This host is not connected to Ait Hub. Sign in and turn on the Hub connection, then try again.",
  webhookCenterUnsupported: "This Ait Hub does not support webhooks yet.",
  webhookAutomationUnavailable: "Automation is not turned on for this Ait Hub.",
  webhookLimitReached:
    "Your account has reached its webhook limit. Delete one you no longer use, then try again.",
  webhookCenterError: "Ait Hub could not set up the webhook. Try again later.",
  imessageGuideStep1: "Create a Photon Beta project at app.beta.photon.codes.",
  imessageGuideStep2:
    "In that project, create an API key with project:read, project:write, platforms:read and platforms:write.",
  imessageGuideStep3:
    "Enter the Project ID and API key below, along with your own phone number or iMessage email.",
  imessagePhotonOpen: "Open Photon",
  imessagePrivacyNotice:
    "Messages with this bot pass through Photon's service. Only direct messages are supported, not group chats.",
  imessageProjectId: "Project ID",
  imessageApiKey: "API key",
  imessageApiKeyHint: "Ait checks the key with Photon and stores it privately on this host.",
  imessageHandle: "Your phone number or iMessage email",
  imessageHandleHint:
    "The address you send iMessages from. Write phone numbers in international format, such as +14155550123.",
  imessageContinue: "Continue",
  imessagePairPhoneNumber: "Send to",
  imessagePairCode: "Code",
  imessagePairWaiting:
    "Send this code as an iMessage, not a text message, from exactly {{handle}}. Scanning the QR code or opening the link fills it in for you. Keep this page open until it finishes.",
  imessagePairExpires: "The code expires in {{minutes}} min.",
  imessagePairOpen: "Open in Messages",
  imessagePairQrLabel: "QR code that opens Messages with the code filled in",
  imessageInvalidKey:
    "Photon rejected this Project ID or API key. Check both, and make sure the key has all four permissions.",
  imessageInvalidHandle:
    "Enter a phone number in international format, such as +14155550123, or an iMessage email.",
  imessageDedicatedLine:
    "This Photon project uses dedicated lines, which are not supported. Use a project with shared lines.",
  imessageAlreadyConnected:
    "This Photon project is already connected to a channel on this host. Delete that channel first, or use another project.",
  imessageExpired: "This code expired. Continue again for a new one.",
  imessageUnavailable: "Could not reach Photon. Check this host's connection, then try again.",
  deleteChannel: "Delete channel",
  deleteChannelConfirm: "Delete this channel? Its external connection will be disconnected.",
  notifications,
  tickets,
  status: {
    queued: "Queued",
    sending: "Starting…",
    running: "Working…",
    needs_approval: "Approval required",
    completed: "Completed",
    failed: "Failed",
    uncertain: "Interrupted. Reset the Bot conversation to continue.",
    cancelled: "Cancelled",
  },
  close: "Close",
  retry: "Try again",
  select: "Select",
  addImage: "Add image",
  removeImage: "Remove image",
  openImage: "Open image",
  send: "Send",
  stop: "Stop turn",
  back: "Chat",
  pickFailed: "Failed to select image",
};

/** Fills `{{name}}` placeholders. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (all, name) => String(values[name] ?? all));
}
