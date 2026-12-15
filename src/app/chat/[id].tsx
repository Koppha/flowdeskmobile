import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, AppState, FlatList, Image, Linking, Modal, Pressable, Text, TextInput, TouchableOpacity, View
} from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import {
  ArrowUp, Bell, BellOff, Camera, EllipsisVertical, FileText, Phone, Image as ImageIcon, Keyboard, LogOut, Paperclip, Smile, Trash2, UserPlus, Users, X, type LucideIcon
} from "lucide-react-native";
import { useAuth } from "@/context/auth-context";
import { api, clientHeaders, type ChatConversation, type ChatFile, type ChatMessage, type ChatUpload } from "@/lib/api";
import {
  CHAT_EMOJIS, CHAT_MAX_BODY, CHAT_MAX_FILE_BYTES, CHAT_MAX_FILES, CHAT_REACTIONS, attachmentUrl, convName, convSub, dayLabel, fileSize, isImage, shareAttachment, timeOnly
} from "@/lib/chat";
import { setOpenChat } from "@/lib/notifications";
import ChatAvatar from "@/components/ChatAvatar";
import { KeyboardAvoider, useKeyboardVisible } from "@/components/keyboard";
import { useLayout } from "@/components/layout";
import { layout, makeStyles, radii, spacing, useTheme } from "@/theme";

// One Staff Chat conversation. Loads the last 50 messages, polls every 3 s for
// newer ones while on screen (no WebSockets on the backend - same as the
// portal), and loads earlier ones on scrolling up. Every ~30 s the latest
// window is re-read so messages someone deleted disappear here too.
const POLL_MS = 3000;
const PAGE = 50;
const RESYNC_EVERY = 10;

type Row = { key: string; kind: "day"; label: string } | { key: string; kind: "msg"; msg: ChatMessage; showName: boolean };
type MenuItem = { label: string; icon: LucideIcon; danger?: boolean; onPress: () => void };

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]) {
  if (!incoming.length) return current;
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export default function ChatConversationScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  const router = useRouter();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = String(rawId || "");
  const { user } = useAuth();
  const me = user?.userId || "";
  const { gutter } = useLayout();
  const padX = { paddingHorizontal: gutter(layout.maxWideWidth, spacing.md) };
  const insets = useSafeAreaInsets();
  const keyboardUp = useKeyboardVisible();

  const [conv, setConv] = useState<ChatConversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [reads, setReads] = useState<{ user_id: string; last_read_at: string }[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<ChatUpload[]>([]);
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState<MenuItem[] | null>(null);
  // Long-press on a message: react with an emoji, or delete my own.
  const [msgMenu, setMsgMenu] = useState<ChatMessage | null>(null);
  // The composer's emoji panel (instead of the keyboard).
  const [emojiOpen, setEmojiOpen] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const [auth, setAuth] = useState<string>("");

  // The latest messages for the poll/load-earlier callbacks (merging dedupes, so a stale read is harmless).
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages || [];
  }, [messages]);
  const polling = useRef(false);
  const ticks = useRef(0);
  const firstLoad = useRef(true);

  useEffect(() => {
    clientHeaders().then((h) => setAuth(h.Authorization || "")).catch(() => {});
  }, []);

  const loadConv = useCallback(async () => {
    const all = await api.chatConversations();
    const found = all.find((c) => c.id === id) || null;
    setConv(found);
    if (!found) setLoadError("This chat isn't available. You may have left it, or it was removed.");
    return found;
  }, [id]);

  const markRead = useCallback(() => {
    api.chatMarkRead(id).catch(() => {});
  }, [id]);

  // First load (and again whenever the screen regains focus).
  const loadLatest = useCallback(async () => {
    const r = await api.chatMessages(id, { limit: PAGE });
    setMessages((cur) => mergeMessages(cur || [], r.messages));
    setReads(r.reads);
    if (firstLoad.current) {
      firstLoad.current = false;
      setHasMore(r.messages.length === PAGE);
    }
    markRead();
  }, [id, markRead]);

  const poll = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      ticks.current += 1;
      if (ticks.current % RESYNC_EVERY === 0) {
        await loadLatest();
        return;
      }
      const last = messagesRef.current[messagesRef.current.length - 1];
      const r = await api.chatMessages(id, last ? { after: last.created_at, limit: 200 } : { limit: PAGE });
      setReads(r.reads);
      if (r.messages.length) {
        setMessages((cur) => mergeMessages(cur || [], r.messages));
        if (r.messages.some((m) => m.sender_id !== me)) markRead();
      }
    } catch {
      // A missed poll is fine - the next one catches up.
    } finally {
      polling.current = false;
    }
  }, [id, me, loadLatest, markRead]);

  // While this chat is on screen, its pushes stay quiet (lib/notifications.ts).
  useFocusEffect(
    useCallback(() => {
      setOpenChat(id);
      return () => setOpenChat(null);
    }, [id])
  );

  useFocusEffect(
    useCallback(() => {
      let stop = false;
      (async () => {
        try {
          const found = await loadConv();
          if (found && !stop) await loadLatest();
        } catch (e: any) {
          if (!stop) setLoadError(e?.status === 404 ? "Chat isn't switched on for FlowDesk." : e?.message || "Couldn't load this chat.");
        }
      })();
      const t = setInterval(() => {
        if (AppState.currentState === "active") void poll();
      }, POLL_MS);
      return () => {
        stop = true;
        clearInterval(t);
      };
    }, [loadConv, loadLatest, poll])
  );

  async function loadOlder() {
    const first = messagesRef.current[0];
    if (!hasMore || loadingOlder || !first) return;
    setLoadingOlder(true);
    try {
      const r = await api.chatMessages(id, { before: first.created_at, limit: PAGE });
      setMessages((cur) => mergeMessages(cur || [], r.messages));
      setHasMore(r.messages.length === PAGE);
    } catch {
      // Try again on the next scroll.
    } finally {
      setLoadingOlder(false);
    }
  }

  // ── Sending ──────────────────────────────────────────────────────────────
  function addFiles(picked: ChatUpload[]) {
    const tooBig = picked.filter((f) => (f.size || 0) > CHAT_MAX_FILE_BYTES);
    const ok = picked.filter((f) => (f.size || 0) <= CHAT_MAX_FILE_BYTES);
    if (tooBig.length) Alert.alert("File too large", `Files can be at most ${CHAT_MAX_FILE_BYTES / 1024 / 1024} MB: ${tooBig.map((f) => f.name).join(", ")}`);
    setFiles((cur) => {
      const next = [...cur, ...ok];
      if (next.length > CHAT_MAX_FILES) Alert.alert("Too many files", `You can send up to ${CHAT_MAX_FILES} files in one message.`);
      return next.slice(0, CHAT_MAX_FILES);
    });
  }

  async function fromCamera() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return Alert.alert("Camera access needed", "Allow camera access in Settings to send photos.");
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.7 });
    if (!res.canceled)
      addFiles(res.assets.map((a) => ({ uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, type: a.mimeType || "image/jpeg", size: a.fileSize })));
  }
  async function fromPhotos() {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.7, allowsMultipleSelection: true, selectionLimit: CHAT_MAX_FILES });
    if (!res.canceled)
      addFiles(res.assets.map((a) => ({ uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, type: a.mimeType || "image/jpeg", size: a.fileSize })));
  }
  async function fromFiles() {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (!res.canceled)
      addFiles(res.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream", size: a.size })));
  }

  function attachMenu() {
    setMenu([
      { label: "Take a photo", icon: Camera, onPress: () => void fromCamera() },
      { label: "Photos", icon: ImageIcon, onPress: () => void fromPhotos() },
      { label: "Files", icon: FileText, onPress: () => void fromFiles() }
    ]);
  }

  async function send() {
    const body = input.trim();
    if ((!body && !files.length) || sending) return;
    setSending(true);
    try {
      const sent = await api.chatSend(id, body, files);
      setInput("");
      setFiles([]);
      if (sent?.id) setMessages((cur) => mergeMessages(cur || [], [sent]));
      else void poll();
    } catch (e: any) {
      Alert.alert("Not sent", e?.message || "The message couldn't be sent. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  // Toggle my reaction - the backend answers with the message's reactions now.
  async function react(m: ChatMessage, emoji: string) {
    try {
      const updated = await api.chatReact(m.id, emoji);
      if (updated?.id) setMessages((cur) => (cur || []).map((x) => (x.id === m.id ? { ...x, reactions: updated.reactions || [] } : x)));
    } catch (e: any) {
      Alert.alert("Couldn't react", e?.message || "Try again.");
    }
  }

  function addEmoji(e: string) {
    setInput((cur) => (cur + e).slice(0, CHAT_MAX_BODY));
  }

  function toggleEmojiPanel() {
    if (emojiOpen) {
      setEmojiOpen(false);
      inputRef.current?.focus();
    } else {
      inputRef.current?.blur();
      setEmojiOpen(true);
    }
  }

  function confirmDelete(m: ChatMessage) {
    if (m.sender_id !== me || m.kind !== "TEXT" || m.deleted) return;
    Alert.alert("Delete message", "Delete this message for everyone in the chat?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          api
            .chatDeleteMessage(m.id)
            .then(() => setMessages((cur) => (cur || []).map((x) => (x.id === m.id ? { ...x, deleted: true, body: "", files: [] } : x))))
            .catch((e: any) => Alert.alert("Couldn't delete", e?.message || "Try again."))
      }
    ]);
  }

  async function openFile(f: ChatFile) {
    try {
      await shareAttachment(f.id, f.name);
    } catch (e: any) {
      Alert.alert("Couldn't open the file", e?.message || "Check your connection and try again.");
    }
  }

  // ── Phone call (one-to-one chats) ────────────────────────────────────────
  // Dials the colleague's number from their FlowDesk profile with the phone's
  // own dialler - an ordinary call over the mobile network.
  const other = conv?.kind === "DIRECT" ? conv.members.find((m) => m.id !== me) || null : null;
  function callOther() {
    if (!other) return;
    const name = other.full_name || other.email || "They";
    const phone = (other.phone || "").replace(/[^\d+]/g, "");
    if (!phone) {
      Alert.alert("No phone number", `${name} hasn't added a phone number to their FlowDesk profile yet.`);
      return;
    }
    Alert.alert(`Call ${name}?`, other.phone || phone, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Call",
        onPress: () => Linking.openURL(`tel:${phone}`).catch(() => Alert.alert("Couldn't start the call", "This phone can't make calls."))
      }
    ]);
  }

  // ── Conversation menu ────────────────────────────────────────────────────
  function openMenu() {
    if (!conv) return;
    const items: MenuItem[] = [
      {
        label: conv.muted ? "Unmute notifications" : "Mute notifications",
        icon: conv.muted ? Bell : BellOff,
        onPress: () =>
          api
            .chatMute(id, !conv.muted)
            .then(() => setConv({ ...conv, muted: !conv.muted }))
            .catch((e: any) => Alert.alert("Couldn't change", e?.message || "Try again."))
      }
    ];
    if (conv.kind === "GROUP") {
      items.push(
        {
          label: `People (${conv.members.length})`,
          icon: Users,
          onPress: () =>
            Alert.alert(
              conv.title || "Group",
              conv.members.map((m) => `${m.full_name || m.email}${m.role === "OWNER" ? " (owner)" : ""}${m.id === me ? " - you" : ""}`).join("\n")
            )
        },
        {
          label: "Add people",
          icon: UserPlus,
          onPress: () => router.push({ pathname: "/chat/new", params: { add: id, exclude: conv.members.map((m) => m.id).join(",") } })
        },
        {
          label: "Leave group",
          icon: LogOut,
          danger: true,
          onPress: () =>
            Alert.alert("Leave group", `Leave "${conv.title || "this group"}"? You won't get its messages any more.`, [
              { text: "Cancel", style: "cancel" },
              {
                text: "Leave",
                style: "destructive",
                onPress: () =>
                  api
                    .chatRemoveMember(id, me)
                    .then(() => router.back())
                    .catch((e: any) => Alert.alert("Couldn't leave", e?.message || "Try again."))
              }
            ])
        }
      );
    }
    setMenu(items);
  }

  // ── Rows (inverted list: newest first) ───────────────────────────────────
  const rows = useMemo(() => {
    const out: Row[] = [];
    let lastDay = "";
    let prevSender: string | null = null;
    for (const m of messages || []) {
      const day = new Date(m.created_at).toDateString();
      if (day !== lastDay) {
        out.push({ key: `day-${day}`, kind: "day", label: dayLabel(m.created_at) });
        lastDay = day;
        prevSender = null;
      }
      const showName = conv?.kind === "GROUP" && m.kind === "TEXT" && m.sender_id !== me && m.sender_id !== prevSender;
      out.push({ key: m.id, kind: "msg", msg: m, showName });
      prevSender = m.kind === "TEXT" ? m.sender_id : null;
    }
    return out.reverse();
  }, [messages, conv?.kind, me]);

  // 1-to-1 read receipt: "Seen" under my latest message once the other person has read it.
  const seenId = useMemo(() => {
    if (conv?.kind !== "DIRECT" || !messages) return null;
    const mine = [...messages].reverse().find((m) => m.sender_id === me && m.kind === "TEXT" && !m.deleted);
    if (!mine) return null;
    const other = reads[0];
    return other && other.last_read_at >= mine.created_at ? mine.id : null;
  }, [conv?.kind, messages, reads, me]);

  const title = conv ? convName(conv, me) : "";
  const sub = conv ? convSub(conv, me) : "";
  const canSend = Boolean(conv) && !sending && (input.trim().length > 0 || files.length > 0);

  function renderMessage(m: ChatMessage, showName: boolean) {
    if (m.kind === "SYSTEM") {
      return (
        <View style={styles.systemWrap}>
          <Text style={styles.systemText}>{m.body}</Text>
        </View>
      );
    }
    const mine = m.sender_id === me;
    return (
      <View style={[styles.msgWrap, mine ? styles.mineWrap : styles.theirsWrap]}>
        {showName && <Text style={styles.sender}>{m.sender_name || "Former member"}</Text>}
        <Pressable
          onLongPress={() => {
            if (!m.deleted) setMsgMenu(m);
          }}
          delayLongPress={350}
          style={[styles.bubble, mine ? styles.mine : styles.theirs, m.deleted && styles.deletedBubble]}
        >
          {m.deleted ? (
            <Text style={[styles.deletedText, mine && { color: "rgba(255,255,255,0.8)" }]}>Message deleted</Text>
          ) : (
            <>
              {m.files.map((f) =>
                isImage(f.mime) && auth ? (
                  <TouchableOpacity key={f.id} onPress={() => void openFile(f)} accessibilityLabel={`Photo ${f.name}`}>
                    <Image source={{ uri: attachmentUrl(f.id), headers: { Authorization: auth } }} style={styles.photo} resizeMode="cover" />
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity key={f.id} style={[styles.file, mine && styles.fileMine]} onPress={() => void openFile(f)}>
                    <FileText size={18} color={mine ? "#fff" : colors.accent} />
                    <View style={{ flexShrink: 1 }}>
                      <Text style={[styles.fileName, mine && { color: "#fff" }]} numberOfLines={1}>
                        {f.name}
                      </Text>
                      <Text style={[styles.fileSize, mine && { color: "rgba(255,255,255,0.75)" }]}>{fileSize(f.size)}</Text>
                    </View>
                  </TouchableOpacity>
                )
              )}
              {m.body ? (
                <Text style={[styles.body, mine && { color: "#fff" }]} selectable>
                  {m.body}
                </Text>
              ) : null}
            </>
          )}
          <Text style={[styles.time, mine && { color: "rgba(255,255,255,0.75)" }]}>{timeOnly(m.created_at)}</Text>
        </Pressable>
        {!m.deleted && (m.reactions || []).length > 0 && (
          <View style={[styles.reactions, mine && { justifyContent: "flex-end" }]}>
            {(m.reactions || []).map((r) => {
              const minePick = r.user_ids.includes(me);
              return (
                <TouchableOpacity
                  key={r.emoji}
                  style={[styles.reaction, minePick && styles.reactionMine]}
                  onPress={() => void react(m, r.emoji)}
                  onLongPress={() => Alert.alert(r.emoji, r.names.join("\n"))}
                  accessibilityLabel={`${r.emoji} ${r.user_ids.length}${minePick ? ", including you" : ""}`}
                >
                  <Text style={styles.reactionEmoji}>{r.emoji}</Text>
                  <Text style={[styles.reactionCount, minePick && { color: colors.accent }]}>{r.user_ids.length}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        {m.id === seenId && <Text style={styles.seen}>Seen</Text>}
      </View>
    );
  }

  return (
    <KeyboardAvoider style={styles.screen}>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, maxWidth: 260 }}>
              {conv && <ChatAvatar name={title} group={conv.kind === "GROUP"} size={32} userId={other?.id} avatarV={other?.avatar_v} />}
              <View style={{ flexShrink: 1 }}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {title}
              </Text>
              {sub ? (
                <Text style={styles.headerSub} numberOfLines={1}>
                  {sub}
                </Text>
              ) : null}
              </View>
            </View>
          ),
          headerRight: () =>
            conv ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                {other && (
                  <TouchableOpacity onPress={callOther} hitSlop={10} style={{ padding: 4 }} accessibilityLabel={`Call ${other.full_name || "them"}`}>
                    <Phone size={21} color={colors.accent} />
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={openMenu} hitSlop={10} style={{ padding: 4 }} accessibilityLabel="Chat options">
                  <EllipsisVertical size={22} color={colors.ink} />
                </TouchableOpacity>
              </View>
            ) : null
        }}
      />

      {loadError && !conv ? (
        <Text style={[styles.empty, padX]}>{loadError}</Text>
      ) : messages === null ? (
        <ActivityIndicator style={{ marginTop: spacing.xxl }} color={colors.accent} />
      ) : (
        <FlatList
          inverted
          data={rows}
          keyExtractor={(r) => r.key}
          contentContainerStyle={[styles.list, padX]}
          keyboardShouldPersistTaps="handled"
          onEndReached={() => void loadOlder()}
          onEndReachedThreshold={0.3}
          ListFooterComponent={loadingOlder ? <ActivityIndicator style={{ marginVertical: spacing.md }} color={colors.muted} /> : null}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={styles.empty}>No messages yet. Say hello 👋</Text>
            </View>
          }
          renderItem={({ item }) =>
            item.kind === "day" ? (
              <View style={styles.dayWrap}>
                <Text style={styles.day}>{item.label}</Text>
              </View>
            ) : (
              renderMessage(item.msg, item.showName)
            )
          }
        />
      )}

      <View style={[styles.composer, padX, { paddingBottom: spacing.sm + (keyboardUp ? 0 : insets.bottom) }]}>
        {files.length > 0 && (
          <View style={styles.pending}>
            {files.map((f, i) => (
              <View key={`${f.uri}-${i}`} style={styles.pendingChip}>
                <Paperclip size={12} color={colors.accent} />
                <Text style={styles.pendingText} numberOfLines={1}>
                  {f.name}
                </Text>
                <TouchableOpacity onPress={() => setFiles((cur) => cur.filter((_, j) => j !== i))} hitSlop={8} accessibilityLabel={`Remove ${f.name}`}>
                  <X size={13} color={colors.muted} />
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}
        <View style={styles.inputRow}>
          <TouchableOpacity style={styles.attach} onPress={attachMenu} disabled={!conv || sending || files.length >= CHAT_MAX_FILES} accessibilityLabel="Attach">
            <Paperclip size={20} color={files.length >= CHAT_MAX_FILES ? colors.border : colors.muted} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.attach} onPress={toggleEmojiPanel} disabled={!conv || sending} accessibilityLabel={emojiOpen ? "Keyboard" : "Emoji"}>
            {emojiOpen ? <Keyboard size={20} color={colors.accent} /> : <Smile size={20} color={colors.muted} />}
          </TouchableOpacity>
          <TextInput
            ref={inputRef}
            onFocus={() => setEmojiOpen(false)}
            value={input}
            onChangeText={setInput}
            placeholder="Message"
            placeholderTextColor={colors.muted}
            style={styles.input}
            editable={Boolean(conv) && !sending}
            multiline
            maxLength={CHAT_MAX_BODY}
          />
          <TouchableOpacity style={[styles.send, !canSend && styles.sendOff]} onPress={() => void send()} disabled={!canSend} accessibilityLabel="Send">
            {sending ? <ActivityIndicator size="small" color="#fff" /> : <ArrowUp size={18} color="#fff" />}
          </TouchableOpacity>
        </View>
        {emojiOpen && (
          <View style={styles.emojiPanel}>
            {CHAT_EMOJIS.map((e) => (
              <TouchableOpacity key={e} style={styles.emojiKey} onPress={() => addEmoji(e)} accessibilityLabel={e}>
                <Text style={styles.emojiKeyText}>{e}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <Modal visible={msgMenu !== null} transparent animationType="fade" onRequestClose={() => setMsgMenu(null)}>
        <Pressable style={styles.backdrop} onPress={() => setMsgMenu(null)}>
          <View style={[styles.sheet, { paddingBottom: spacing.md + insets.bottom }]}>
            {msgMenu?.kind === "TEXT" && (
              <View style={styles.reactRow}>
                {CHAT_REACTIONS.map((e) => {
                  const picked = Boolean(msgMenu.reactions?.some((r) => r.emoji === e && r.user_ids.includes(me)));
                  return (
                    <TouchableOpacity
                      key={e}
                      style={[styles.reactPick, picked && styles.reactionMine]}
                      onPress={() => {
                        const m = msgMenu;
                        setMsgMenu(null);
                        void react(m, e);
                      }}
                      accessibilityLabel={picked ? `Remove ${e}` : `React ${e}`}
                    >
                      <Text style={styles.reactPickText}>{e}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
            {msgMenu && msgMenu.sender_id === me && msgMenu.kind === "TEXT" && (
              <TouchableOpacity
                style={styles.sheetRow}
                onPress={() => {
                  const m = msgMenu;
                  setMsgMenu(null);
                  setTimeout(() => confirmDelete(m), 250);
                }}
              >
                <Trash2 size={20} color={colors.bad} />
                <Text style={[styles.sheetText, { color: colors.bad }]}>Delete message</Text>
              </TouchableOpacity>
            )}
          </View>
        </Pressable>
      </Modal>

      <Modal visible={menu !== null} transparent animationType="fade" onRequestClose={() => setMenu(null)}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(null)}>
          <View style={[styles.sheet, { paddingBottom: spacing.md + insets.bottom }]}>
            {(menu || []).map((item) => (
              <TouchableOpacity
                key={item.label}
                style={styles.sheetRow}
                onPress={() => {
                  setMenu(null);
                  // Let the sheet close before a picker or alert opens over it.
                  setTimeout(item.onPress, 250);
                }}
              >
                <item.icon size={20} color={item.danger ? colors.bad : colors.ink} />
                <Text style={[styles.sheetText, item.danger && { color: colors.bad }]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Pressable>
      </Modal>
    </KeyboardAvoider>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1, backgroundColor: colors.paper1 },
  headerTitle: { fontSize: 16, fontWeight: "700", color: colors.ink },
  headerSub: { fontSize: 11.5, color: colors.muted },
  list: { paddingVertical: spacing.md, gap: 4 },
  emptyWrap: { transform: [{ scaleY: -1 }], paddingTop: spacing.xxl },
  empty: { fontSize: 13.5, color: colors.muted, textAlign: "center", marginTop: spacing.xl },
  dayWrap: { alignItems: "center", marginVertical: spacing.sm },
  day: { fontSize: 11.5, fontWeight: "600", color: colors.muted, backgroundColor: colors.surface, borderRadius: radii.pill, paddingVertical: 3, paddingHorizontal: 10, overflow: "hidden" },
  systemWrap: { alignItems: "center", marginVertical: 4, paddingHorizontal: spacing.lg },
  systemText: { fontSize: 12, color: colors.muted, textAlign: "center", fontStyle: "italic" },
  msgWrap: { maxWidth: "82%", marginVertical: 2 },
  mineWrap: { alignSelf: "flex-end", alignItems: "flex-end" },
  theirsWrap: { alignSelf: "flex-start", alignItems: "flex-start" },
  sender: { fontSize: 11.5, fontWeight: "700", color: colors.accent, marginBottom: 2, marginLeft: 4 },
  bubble: { borderRadius: radii.lg, paddingVertical: 8, paddingHorizontal: 12, gap: 6 },
  mine: { backgroundColor: colors.accent, borderBottomRightRadius: 4 },
  theirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderBottomLeftRadius: 4 },
  deletedBubble: { opacity: 0.7 },
  deletedText: { fontSize: 13.5, fontStyle: "italic", color: colors.muted },
  body: { fontSize: 14.5, lineHeight: 20, color: colors.ink },
  time: { fontSize: 10.5, color: colors.muted, alignSelf: "flex-end" },
  seen: { fontSize: 11, color: colors.muted, marginTop: 2, marginRight: 4 },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 3 },
  reaction: { flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 2, paddingHorizontal: 7, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  reactionMine: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  reactionEmoji: { fontSize: 13 },
  reactionCount: { fontSize: 11.5, fontWeight: "700", color: colors.muted },
  reactRow: { flexDirection: "row", justifyContent: "space-around", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  reactPick: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "transparent" },
  reactPickText: { fontSize: 26 },
  emojiPanel: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", paddingVertical: spacing.xs },
  emojiKey: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  emojiKeyText: { fontSize: 24 },
  photo: { width: 220, height: 220, borderRadius: radii.md, backgroundColor: colors.paper2 },
  file: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: 8, borderRadius: radii.md, backgroundColor: colors.paper1, maxWidth: 240 },
  fileMine: { backgroundColor: "rgba(255,255,255,0.15)" },
  fileName: { fontSize: 13.5, fontWeight: "600", color: colors.ink },
  fileSize: { fontSize: 11.5, color: colors.muted },
  composer: { paddingTop: spacing.sm, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, gap: spacing.sm },
  pending: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  pendingChip: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: 220, backgroundColor: colors.accentSoft, borderRadius: radii.pill, paddingVertical: 5, paddingHorizontal: 10 },
  pendingText: { flexShrink: 1, fontSize: 12.5, color: colors.accent, fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: spacing.sm },
  attach: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, minHeight: 44, maxHeight: 120, borderWidth: 1, borderColor: colors.border, borderRadius: 22, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, fontSize: 14.5, color: colors.ink, backgroundColor: colors.paper1 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent },
  sendOff: { opacity: 0.45 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl, paddingTop: spacing.sm },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 15, paddingHorizontal: spacing.xl },
  sheetText: { fontSize: 15.5, color: colors.ink, fontWeight: "500" }
}));
