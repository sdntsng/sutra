/** Bundle ids whose last component is not a usable name. */
const KNOWN: Record<string, string> = {
  "com.tinyspeck.slackmacgap": "Slack",
  "com.todesktop.230313mzl4w4u92": "Cursor",
  "company.thebrowser.browser": "Arc",
  "company.thebrowser.dia": "Dia",
  "us.zoom.xos": "Zoom",
  "notion.id": "Notion",
  "com.apple.mobilesms": "Messages",
  "com.apple.mail": "Mail",
  "com.apple.dt.xcode": "Xcode",
  "com.microsoft.vscode": "VS Code",
  "com.microsoft.teams2": "Teams",
  "com.microsoft.edgemac": "Edge",
  "com.google.chrome": "Chrome",
  "com.googlecode.iterm2": "iTerm",
  "com.mitchellh.ghostty": "Ghostty",
  "dev.warp.warp-stable": "Warp",
  "net.whatsapp.whatsapp": "WhatsApp",
  "com.hnc.discord": "Discord",
  "ru.keepcoder.telegram": "Telegram",
  "com.figma.desktop": "Figma",
  "com.linear": "Linear",
  "md.obsidian": "Obsidian",
  "com.openai.chat": "ChatGPT",
  "com.anthropic.claudefordesktop": "Claude",
  "com.brave.browser": "Brave",
  "org.mozilla.firefox": "Firefox",
  "com.spotify.client": "Spotify",
};

/** Human-readable app name for a bundle id ("com.apple.Safari" -> "Safari"). */
export function appName(appId: string | null | undefined): string {
  if (!appId) return "Unknown";
  const known = KNOWN[appId.toLowerCase()];
  if (known) return known;
  const last = appId.split(".").filter(Boolean).pop() ?? appId;
  return last.charAt(0).toUpperCase() + last.slice(1);
}
