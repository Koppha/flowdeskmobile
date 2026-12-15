import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { Tabs } from "expo-router";
import { Home, Inbox, MessageCircle, User, type LucideIcon } from "lucide-react-native";
import { api } from "@/lib/api";
import { useTheme } from "@/theme";

type TabKey = "home" | "inbox" | "profile";
type TabConfig = { key: TabKey; enabled: boolean };

const DEFAULT_TABS: TabConfig[] = [
  { key: "home", enabled: true },
  { key: "inbox", enabled: true },
  { key: "profile", enabled: true }
];

// Route name (file under this (tabs) group) + title + icon per tab key -
// GET /admin/mobile-config only says which are enabled and in what order;
// everything else about a tab stays fixed here.
const TAB_META: Record<TabKey, { route: string; title: string; icon: LucideIcon }> = {
  home: { route: "index", title: "Home", icon: Home },
  inbox: { route: "inbox", title: "Inbox", icon: Inbox },
  profile: { route: "profile", title: "Profile", icon: User }
};

// Chat isn't one of the admin's configurable tabs: it always sits right after
// Home, and shows only while Chat is switched on in the portal (GET
// /chat/unread answers 404 when it's off). Its badge is the unread count.
const CHAT_POLL_MS = 30000;

export default function TabsLayout() {
  const { colors } = useTheme();
  const [tabs, setTabs] = useState<TabConfig[]>(DEFAULT_TABS);
  const [chatUnread, setChatUnread] = useState<number | null>(null);

  useEffect(() => {
    api.mobileConfig()
      .then((r) => {
        const fetched = (r as any)?.tabs as TabConfig[] | undefined;
        // Fail-safe: never actually hide every tab, even if a bad config
        // somehow made it past the admin API's own "at least one" guard.
        if (Array.isArray(fetched) && fetched.length && fetched.some((t) => t.enabled)) {
          setTabs(fetched.filter((t) => TAB_META[t.key]));
        }
      })
      .catch(() => {
        // Keep the default (all three visible) if the config can't be
        // fetched - never leave the app with no way to navigate.
      });
  }, []);

  useEffect(() => {
    const load = () =>
      api.chatUnread()
        .then((r) => setChatUnread(r.total ?? 0))
        .catch((e: any) => {
          // Off in the portal: hide the tab. Any other failure (offline...)
          // keeps whatever we last knew.
          if (e?.status === 404) setChatUnread(null);
        });
    void load();
    const t = setInterval(() => {
      if (AppState.currentState === "active") void load();
    }, CHAT_POLL_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void load();
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, []);

  const homeAt = tabs.findIndex((t) => t.key === "home");
  const chatAt = homeAt >= 0 ? homeAt + 1 : 0;

  const chatScreen = (
    <Tabs.Screen
      key="chat"
      name="chat"
      options={{
        title: "Chat",
        tabBarIcon: ({ color, size }) => <MessageCircle color={color} size={size} />,
        tabBarBadge: chatUnread ? (chatUnread > 99 ? "99+" : chatUnread) : undefined,
        tabBarBadgeStyle: { backgroundColor: colors.accent, color: "#fff", fontSize: 10, fontWeight: "700" },
        href: chatUnread === null ? null : undefined
      }}
    />
  );

  const screens = tabs.map((t) => {
    const meta = TAB_META[t.key];
    return (
      <Tabs.Screen
        key={t.key}
        name={meta.route}
        options={{
          title: meta.title,
          tabBarIcon: ({ color, size }) => <meta.icon color={color} size={size} />,
          // Hides the tab bar button when disabled (Expo Router's
          // documented pattern) without unregistering the route - the
          // screen stays reachable, it just isn't the initial route's
          // problem to solve.
          href: t.enabled ? undefined : null
        }}
      />
    );
  });
  screens.splice(chatAt, 0, chatScreen);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 10.5, fontWeight: "700" }
      }}
    >
      {screens}
    </Tabs>
  );
}
