import { useState } from "react";
import { Image, Text, View } from "react-native";
import { Users } from "lucide-react-native";
import { initials } from "@/lib/chat";
import { avatarUrl, useAuthHeader } from "@/lib/avatar";
import { useTheme } from "@/theme";

/**
 * A person's profile picture when they have one (userId + avatarV), otherwise
 * their initials; or a group icon - same look as the portal's Chat.
 */
export default function ChatAvatar({
  name,
  group,
  size = 42,
  userId,
  avatarV
}: {
  name: string | null;
  group?: boolean;
  size?: number;
  userId?: string | null;
  avatarV?: number | null;
}) {
  const { colors } = useTheme();
  const auth = useAuthHeader();
  // A picture that fails to load (deleted meanwhile, offline) falls back to initials.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = !group && userId && avatarV ? avatarUrl(userId, avatarV) : null;
  const showPhoto = Boolean(url && auth && failedUrl !== url);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        backgroundColor: group ? colors.goodSoft : colors.accentSoft
      }}
    >
      {group ? (
        <Users size={size * 0.45} color={colors.good} />
      ) : showPhoto ? (
        <Image
          source={{ uri: url!, headers: { Authorization: auth } }}
          style={{ width: size, height: size }}
          onError={() => setFailedUrl(url)}
          accessibilityLabel={name ? `${name}'s photo` : "Profile photo"}
        />
      ) : (
        <Text style={{ color: colors.accent, fontWeight: "700", fontSize: size * 0.36 }}>{initials(name)}</Text>
      )}
    </View>
  );
}
