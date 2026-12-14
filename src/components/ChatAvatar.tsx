import { Text, View } from "react-native";
import { Users } from "lucide-react-native";
import { initials } from "@/lib/chat";
import { useTheme } from "@/theme";

/** A person's initials, or a group icon - same look as the portal's Chat. */
export default function ChatAvatar({ name, group, size = 42 }: { name: string | null; group?: boolean; size?: number }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: group ? colors.goodSoft : colors.accentSoft
      }}
    >
      {group ? (
        <Users size={size * 0.45} color={colors.good} />
      ) : (
        <Text style={{ color: colors.accent, fontWeight: "700", fontSize: size * 0.36 }}>{initials(name)}</Text>
      )}
    </View>
  );
}
