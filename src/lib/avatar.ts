import { useEffect, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { API, api, clientHeaders } from "./api";

// Profile pictures (backend modules/avatars): GET /avatars/:userId?v=<avatar_v>
// needs the session token, like chat photos. avatar_v changes with every new
// photo, so the URL changes too and cached copies never go stale.

export const avatarUrl = (userId: string, v: number) => `${API}/avatars/${userId}?v=${v}`;

let cachedAuth = "";
/** The Authorization header for loading pictures (read once, then shared). */
export function useAuthHeader() {
  const [auth, setAuth] = useState(cachedAuth);
  useEffect(() => {
    if (cachedAuth) return;
    clientHeaders()
      .then((h) => {
        cachedAuth = h.Authorization || "";
        setAuth(cachedAuth);
      })
      .catch(() => {});
  }, []);
  return auth;
}

/** Signing out / in as someone else: forget the cached token. */
export function resetAvatarAuth() {
  cachedAuth = "";
}

/**
 * Take or choose a photo (cropped square on the phone), upload it, and return
 * the new avatar_v - or null when cancelled.
 */
export async function pickAndUploadAvatar(source: "camera" | "library"): Promise<number | null> {
  const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 0.8 };
  let res: ImagePicker.ImagePickerResult;
  if (source === "camera") {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error("Allow camera access in Settings to take a profile photo.");
    res = await ImagePicker.launchCameraAsync(opts);
  } else {
    res = await ImagePicker.launchImageLibraryAsync(opts);
  }
  if (res.canceled || !res.assets[0]) return null;
  const a = res.assets[0];
  const r = await api.setAvatar({ uri: a.uri, name: a.fileName || `profile-${Date.now()}.jpg`, type: a.mimeType || "image/jpeg" });
  return r.avatar_v;
}
