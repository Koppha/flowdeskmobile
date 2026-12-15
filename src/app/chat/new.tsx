import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { CheckSquare, Search, Square, Users, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/auth-context";
import { api } from "@/lib/api";
import ChatAvatar from "@/components/ChatAvatar";
import { KeyboardAvoider } from "@/components/keyboard";
import { useLayout } from "@/components/layout";
import { layout, makeStyles, radii, spacing, useTheme } from "@/theme";

// Pick people from the company directory (active users, company-wide):
//  - default: tap one person to open (or create) the 1-to-1 chat with them;
//  - "New group": a name plus several people;
//  - ?add=<conversationId>: add people to an existing group.
type Person = { id: string; full_name: string | null; email: string; title?: string | null; department: string | null };
const MAX_SHOWN = 80;

export default function NewChatScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  const router = useRouter();
  const { user } = useAuth();
  const me = user?.userId || "";
  const { add, exclude } = useLocalSearchParams<{ add?: string; exclude?: string }>();
  const addTo = typeof add === "string" && add ? add : null;
  const { gutter } = useLayout();
  const insets = useSafeAreaInsets();
  const padX = { paddingHorizontal: gutter(layout.maxWideWidth, spacing.lg) };

  const [people, setPeople] = useState<Person[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [groupMode, setGroupMode] = useState(Boolean(addTo));
  const [groupName, setGroupName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const excluded = useMemo(() => new Set([me, ...(typeof exclude === "string" && exclude ? exclude.split(",") : [])]), [me, exclude]);

  useEffect(() => {
    api.companyDirectory().then(
      (rows) => setPeople((Array.isArray(rows) ? rows : []).filter((p) => !excluded.has(p.id))),
      (e: any) => setLoadError(e?.message || "Couldn't load the company directory.")
    );
  }, [excluded]);

  const byId = useMemo(() => new Map((people || []).map((p) => [p.id, p])), [people]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (people || [])
      .filter((p) => !t || [p.full_name, p.email, p.title, p.department].some((v) => String(v || "").toLowerCase().includes(t)))
      .slice(0, MAX_SHOWN);
  }, [people, q]);

  async function openDirect(id: string) {
    setBusy(true);
    setError(null);
    try {
      const c = await api.chatOpenDirect(id);
      router.replace({ pathname: "/chat/[id]", params: { id: c.id } });
    } catch (e: any) {
      setError(e?.message || "Couldn't start the chat.");
      setBusy(false);
    }
  }

  async function finishGroup() {
    setError(null);
    if (!picked.length) return setError(addTo ? "Choose who to add." : "Choose at least one person.");
    if (!addTo && !groupName.trim()) return setError("Give the group a name.");
    setBusy(true);
    try {
      if (addTo) {
        await api.chatAddMembers(addTo, picked);
        router.back();
      } else {
        const c = await api.chatCreateGroup(groupName.trim(), picked);
        router.replace({ pathname: "/chat/[id]", params: { id: c.id } });
      }
    } catch (e: any) {
      setError(e?.message || "Something went wrong.");
      setBusy(false);
    }
  }

  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <KeyboardAvoider style={styles.screen}>
      <Stack.Screen options={{ title: addTo ? "Add people" : groupMode ? "New group" : "New chat" }} />
      <View style={[styles.top, padX]}>
        {!addTo && !groupMode && (
          <TouchableOpacity style={styles.groupRow} onPress={() => setGroupMode(true)}>
            <ChatAvatar name={null} group size={38} />
            <Text style={styles.groupText}>New group</Text>
          </TouchableOpacity>
        )}
        {groupMode && !addTo && (
          <TextInput
            value={groupName}
            onChangeText={setGroupName}
            maxLength={80}
            placeholder="Group name, e.g. Finance team"
            placeholderTextColor={colors.muted}
            style={styles.input}
          />
        )}
        <View style={styles.search}>
          <Search size={16} color={colors.muted} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Search by name, email, job title or department"
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            autoCorrect={false}
          />
        </View>
        {groupMode && picked.length > 0 && (
          <View style={styles.chips}>
            {picked.map((id) => (
              <TouchableOpacity key={id} style={styles.chip} onPress={() => toggle(id)} accessibilityLabel={`Remove ${byId.get(id)?.full_name || ""}`}>
                <Text style={styles.chipText} numberOfLines={1}>
                  {byId.get(id)?.full_name || byId.get(id)?.email}
                </Text>
                <X size={12} color={colors.accent} />
              </TouchableOpacity>
            ))}
          </View>
        )}
        {error && <Text style={styles.error}>{error}</Text>}
      </View>

      {people === null ? (
        loadError ? <Text style={[styles.empty, padX]}>{loadError}</Text> : <ActivityIndicator style={{ marginTop: spacing.xl }} color={colors.accent} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(p) => p.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<Text style={[styles.empty, padX]}>Nobody matches.</Text>}
          renderItem={({ item: p }) => {
            const on = picked.includes(p.id);
            return (
              <TouchableOpacity style={[styles.row, padX]} disabled={busy} onPress={() => (groupMode ? toggle(p.id) : void openDirect(p.id))}>
                <ChatAvatar name={p.full_name || p.email} size={38} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.name} numberOfLines={1}>
                    {p.full_name || p.email}
                  </Text>
                  <Text style={styles.sub} numberOfLines={1}>
                    {[p.title, p.department].filter(Boolean).join(" · ") || p.email}
                  </Text>
                </View>
                {groupMode && (on ? <CheckSquare size={20} color={colors.accent} /> : <Square size={20} color={colors.muted} />)}
              </TouchableOpacity>
            );
          }}
        />
      )}

      {groupMode && (
        <View style={[styles.footer, padX, { paddingBottom: spacing.md + insets.bottom }]}>
          <TouchableOpacity style={[styles.primary, (busy || !picked.length) && styles.primaryOff]} disabled={busy} onPress={() => void finishGroup()}>
            {busy ? <ActivityIndicator color="#fff" size="small" /> : <Users size={18} color="#fff" />}
            <Text style={styles.primaryText}>
              {addTo
                ? picked.length
                  ? `Add ${picked.length} ${picked.length === 1 ? "person" : "people"}`
                  : "Add people"
                : `Create group${picked.length ? ` (${picked.length + 1})` : ""}`}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {busy && !groupMode && <ActivityIndicator style={styles.busy} color={colors.accent} />}
    </KeyboardAvoider>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1, backgroundColor: colors.surface },
  top: { paddingTop: spacing.md, paddingBottom: spacing.sm, gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  groupRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 4 },
  groupText: { fontSize: 15, fontWeight: "700", color: colors.good },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14.5, color: colors.ink, backgroundColor: colors.paper1 },
  search: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.pill, paddingHorizontal: 14, backgroundColor: colors.paper1 },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: colors.ink },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 200, backgroundColor: colors.accentSoft, borderRadius: radii.pill, paddingVertical: 4, paddingLeft: 10, paddingRight: 8 },
  chipText: { color: colors.accent, fontSize: 12.5, fontWeight: "600", flexShrink: 1 },
  error: { fontSize: 13, color: colors.bad },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  name: { fontSize: 14.5, fontWeight: "600", color: colors.ink },
  sub: { fontSize: 12, color: colors.muted, marginTop: 1 },
  empty: { fontSize: 13.5, color: colors.muted, textAlign: "center", marginTop: spacing.xl },
  footer: { paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface },
  primary: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm, paddingVertical: 13, borderRadius: radii.md, backgroundColor: colors.accent },
  primaryOff: { opacity: 0.5 },
  primaryText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  busy: { position: "absolute", top: "45%", alignSelf: "center" }
}));
