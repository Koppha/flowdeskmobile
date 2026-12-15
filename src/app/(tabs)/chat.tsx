import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, FlatList, RefreshControl, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BellOff, MessageSquarePlus, Search } from "lucide-react-native";
import { useAuth } from "@/context/auth-context";
import { api, type ChatConversation } from "@/lib/api";
import { convName, preview, shortTime } from "@/lib/chat";
import ChatAvatar from "@/components/ChatAvatar";
import { useLayout } from "@/components/layout";
import { layout, makeStyles, radii, spacing, useTheme } from "@/theme";

// Staff Chat: my conversations, newest first, with unread counts. Polls every
// 5 s while on screen (the backend has no WebSockets - same as the portal).
// The second tab (Home, Chat, Inbox, Profile); hidden while Chat is off.
const POLL_MS = 5000;

export default function ChatListScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  // No navigation header: clear the status bar (taller on iPhone) ourselves.
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const me = user?.userId || "";
  const { gutter } = useLayout();
  const padX = { paddingHorizontal: gutter(layout.maxWideWidth, spacing.lg) };
  const [convs, setConvs] = useState<ChatConversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [q, setQ] = useState("");
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      setConvs(await api.chatConversations());
      setError(null);
    } catch (e: any) {
      setError(e?.status === 404 ? "Chat isn't switched on for FlowDesk yet. An administrator can turn it on in the portal." : e?.message || "Couldn't load your chats.");
    } finally {
      loading.current = false;
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
      const t = setInterval(() => {
        if (AppState.currentState === "active") void load();
      }, POLL_MS);
      return () => clearInterval(t);
    }, [load])
  );

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || !convs) return convs || [];
    return convs.filter((c) => [convName(c, me), ...c.members.map((m) => m.full_name || m.email || "")].some((v) => v.toLowerCase().includes(t)));
  }, [convs, q, me]);

  async function onRefresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  return (
    <View style={styles.screen}>
      <View style={[styles.header, padX, { paddingTop: spacing.xl + insets.top }]}>
        <Text style={styles.title}>Chat</Text>
        <TouchableOpacity onPress={() => router.push("/chat/new")} hitSlop={10} accessibilityLabel="New chat" style={styles.headerButton}>
          <MessageSquarePlus size={24} color={colors.accent} />
        </TouchableOpacity>
      </View>
      {convs === null && !error ? (
        <ActivityIndicator style={{ marginTop: spacing.xxl }} color={colors.accent} />
      ) : error && convs === null ? (
        <Text style={[styles.empty, padX]}>{error}</Text>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(c) => c.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            convs && convs.length > 4 ? (
              <View style={[styles.searchWrap, padX]}>
                <View style={styles.search}>
                  <Search size={16} color={colors.muted} />
                  <TextInput value={q} onChangeText={setQ} placeholder="Search chats" placeholderTextColor={colors.muted} style={styles.searchInput} />
                </View>
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={[styles.emptyWrap, padX]}>
              <Text style={styles.emptyTitle}>{q ? "No chats match." : "No chats yet"}</Text>
              {!q && (
                <>
                  <Text style={styles.empty}>Message a colleague, or start a group for your team.</Text>
                  <TouchableOpacity style={styles.startButton} onPress={() => router.push("/chat/new")}>
                    <MessageSquarePlus size={18} color="#fff" />
                    <Text style={styles.startText}>Start a chat</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          }
          renderItem={({ item: c }) => {
            const unread = c.unread > 0;
            return (
              <TouchableOpacity style={[styles.row, padX]} onPress={() => router.push({ pathname: "/chat/[id]", params: { id: c.id } })}>
                {(() => {
                  const other = c.kind === "DIRECT" ? c.members.find((m) => m.id !== me) : undefined;
                  return <ChatAvatar name={convName(c, me)} group={c.kind === "GROUP"} userId={other?.id} avatarV={other?.avatar_v} />;
                })()}
                <View style={styles.rowText}>
                  <View style={styles.rowTop}>
                    <Text style={[styles.name, unread && styles.bold]} numberOfLines={1}>
                      {convName(c, me)}
                    </Text>
                    {c.muted && <BellOff size={13} color={colors.muted} />}
                    <Text style={[styles.time, unread && { color: colors.accent }]}>{shortTime(c.last_message?.created_at || c.last_message_at)}</Text>
                  </View>
                  <View style={styles.rowTop}>
                    <Text style={[styles.preview, unread && styles.previewUnread]} numberOfLines={1}>
                      {preview(c, me)}
                    </Text>
                    {unread && (
                      <View style={[styles.unread, c.muted && { backgroundColor: colors.muted }]}>
                        <Text style={styles.unreadText}>{c.unread > 99 ? "99+" : c.unread}</Text>
                      </View>
                    )}
                  </View>
                </View>
              </TouchableOpacity>
            );
          }}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1, backgroundColor: colors.surface },
  // Same title as the Inbox tab, with the new-chat button beside it.
  header: { paddingTop: spacing.xl, paddingBottom: spacing.sm, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 30, fontWeight: "700", color: colors.ink, letterSpacing: -0.3 },
  headerButton: { padding: 4 },
  searchWrap: { paddingVertical: spacing.sm },
  search: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.pill, paddingHorizontal: 14, backgroundColor: colors.paper1 },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: colors.ink },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  rowText: { flex: 1, gap: 3 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flex: 1, fontSize: 15, fontWeight: "600", color: colors.ink },
  bold: { fontWeight: "700" },
  time: { fontSize: 11.5, color: colors.muted },
  preview: { flex: 1, fontSize: 13, color: colors.muted },
  previewUnread: { color: colors.ink, fontWeight: "600" },
  unread: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  unreadText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  emptyWrap: { alignItems: "center", paddingTop: spacing.xxl, gap: spacing.sm },
  emptyTitle: { fontSize: 16, fontWeight: "700", color: colors.ink },
  empty: { fontSize: 13.5, color: colors.muted, textAlign: "center", marginTop: spacing.lg },
  startButton: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md, paddingVertical: 11, paddingHorizontal: 18, borderRadius: radii.pill, backgroundColor: colors.accent },
  startText: { color: "#fff", fontWeight: "700", fontSize: 14 }
}));
