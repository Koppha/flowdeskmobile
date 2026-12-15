import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { API, clientHeaders, type ChatConversation } from "./api";

// Shared bits of Staff Chat (src/app/chat/*), same wording as the portal's Chat page.

export const CHAT_MAX_FILES = 5;
export const CHAT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const CHAT_MAX_BODY = 4000;
/** Reactions the backend accepts (REACTION_EMOJIS in chat.routes.ts) - same as the portal. */
export const CHAT_REACTIONS = ["👍", "❤️", "😂", "✅", "🙏", "👀"];
/** The composer's emoji panel: common ones, one tap to add to the message. */
export const CHAT_EMOJIS = [
  "😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "🙂", "😉", "😍", "🥰", "😘", "😎", "🤩",
  "🤔", "🤗", "😐", "😏", "🙄", "😬", "😴", "😢", "😭", "😤", "😡", "😱", "🤯", "🥳", "😇", "🤝",
  "👍", "👎", "👏", "🙌", "🙏", "💪", "👌", "✌️", "🤞", "👋", "👀", "❤️", "💯", "🔥", "✨", "🎉",
  "✅", "❌", "⚠️", "❓", "⏰", "📅", "📌", "📎", "📄", "💰", "🚗", "✈️", "☕", "🍽️", "🎂", "⭐"
];

export function initials(name: string | null | undefined) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function convName(c: ChatConversation, me: string) {
  if (c.kind === "GROUP") return c.title || "Group";
  const other = c.members.find((m) => m.id !== me);
  return other?.full_name || other?.email || "Chat";
}

export function convSub(c: ChatConversation, me: string) {
  if (c.kind === "GROUP") return `${c.members.length} people`;
  return c.members.find((m) => m.id !== me)?.title || "";
}

export function preview(c: ChatConversation, me: string) {
  const m = c.last_message;
  if (!m) return "No messages yet";
  if (m.deleted) return "Message deleted";
  const who =
    m.kind === "SYSTEM" ? "" : m.sender_id === me ? "You: " : c.kind === "GROUP" && m.sender_name ? `${m.sender_name.split(" ")[0]}: ` : "";
  return `${who}${m.body || (m.files ? `📎 ${m.files} file${m.files === 1 ? "" : "s"}` : "")}`;
}

export function shortTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function timeOnly(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

export function fileSize(n: number) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function isImage(mime: string | null | undefined) {
  return /^image\/(png|jpe?g|gif|webp)$/i.test(mime || "");
}

export const attachmentUrl = (id: string) => `${API}/chat/attachments/${id}`;

/** Downloads a chat file with the session token, then opens the share sheet (Save, open in another app, send on). */
export async function shareAttachment(id: string, name: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
  const headers = await clientHeaders();
  // A fresh folder per download, so the original file name never collides.
  const dir = new Directory(Paths.cache, "chat", String(Date.now()));
  dir.create({ intermediates: true, idempotent: true });
  const file = await File.createDownloadTask(attachmentUrl(id), new File(dir, name.replace(/[\\/:*?"<>|]+/g, "_") || "file"), {
    headers: { Authorization: headers.Authorization || "" }
  }).downloadAsync();
  if (!file) throw new Error("The download didn't finish.");
  await Sharing.shareAsync(file.uri, { dialogTitle: name });
}
