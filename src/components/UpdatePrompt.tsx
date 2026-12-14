import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Modal, Text, View } from "react-native";
import { Download } from "lucide-react-native";
import { availableUpdate, downloadAndInstall, installedVersion } from "@/lib/app-update";
import { PrimaryButton } from "@/components/form";
import { makeStyles, radii, spacing, useTheme } from "@/theme";

// "A new version of FlowDesk is ready" pop-up: when the portal has a newer APK
// than this app (an admin uploaded one on Get the App), it asks right away -
// at sign-in / unlock and whenever the app comes back to the foreground (e.g.
// from the "New mobile app release" push). "Update now" downloads it inside
// the app, with progress, and opens Android's installer. "Later" hides it
// until the app is next opened; Home's UpdateBanner stays as a reminder.

type Update = { version: string; sizeBytes: number | null };

export default function UpdatePrompt({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [update, setUpdate] = useState<Update | null>(null);
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "Later" for this version - until the app is opened again.
  const dismissed = useRef<string | null>(null);
  const busy = progress !== null;

  const check = useCallback(() => {
    availableUpdate()
      .then((u) => {
        setUpdate(u);
        if (u && dismissed.current !== u.version) {
          setError(null);
          setVisible(true);
        }
      })
      .catch(() => {});
  }, []);

  // Each sign-in / unlock.
  useEffect(() => {
    if (active) check();
  }, [active, check]);

  // Back from the background (a release push, or just returning to the app).
  useEffect(() => {
    if (!active) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active" && progress === null) check();
    });
    return () => sub.remove();
  }, [active, check, progress]);

  async function install() {
    if (!update) return;
    setError(null);
    setProgress(0);
    try {
      await downloadAndInstall(update.version, setProgress);
      // Android's installer is open now; if they back out of it, offer again later.
      setVisible(false);
    } catch (e: any) {
      setError(`${e?.message || "The download failed."} Check your connection and try again, or use Get the App on the FlowDesk portal.`);
    } finally {
      setProgress(null);
    }
  }

  function later() {
    if (busy) return;
    dismissed.current = update?.version ?? null;
    setVisible(false);
  }

  if (!update) return null;
  const size = update.sizeBytes ? `${Math.round(update.sizeBytes / 1048576)} MB` : null;
  const pct = progress !== null ? Math.round(progress * 100) : 0;

  return (
    <Modal visible={visible && active} transparent animationType="fade" onRequestClose={later}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <View style={styles.icon}>
            <Download size={24} color={colors.accent} />
          </View>
          <Text style={styles.title}>Update available</Text>
          <Text style={styles.body}>
            FlowDesk {update.version} is ready. You have {installedVersion}. Update now to get the latest features and fixes.
          </Text>
          {size && !busy && <Text style={styles.meta}>Download size: {size}</Text>}

          {busy && (
            <View style={styles.progressWrap} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }}>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.max(pct, 3)}%` }]} />
              </View>
              <Text style={styles.meta}>{pct < 100 ? `Downloading… ${pct}%` : "Opening the installer…"}</Text>
            </View>
          )}
          {error && <Text style={styles.error}>{error}</Text>}

          <View style={styles.actions}>
            <PrimaryButton label={busy ? "Downloading…" : error ? "Try again" : "Update now"} onPress={install} disabled={busy} />
            {!busy && <PrimaryButton label="Later" variant="secondary" onPress={later} />}
          </View>
          {!busy && <Text style={styles.hint}>When Android asks, tap Install. Your sign-in and settings stay as they are.</Text>}
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((colors) => ({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center", padding: spacing.lg },
  card: { width: "100%", maxWidth: 420, backgroundColor: colors.surface, borderRadius: radii.lg, padding: spacing.lg, gap: spacing.sm },
  icon: { width: 48, height: 48, borderRadius: radii.md, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  title: { fontSize: 19, fontWeight: "700", color: colors.ink },
  body: { fontSize: 14, lineHeight: 20, color: colors.ink },
  meta: { fontSize: 12.5, color: colors.muted },
  progressWrap: { gap: 6, marginTop: spacing.sm },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.paper1, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.accent },
  error: { fontSize: 13, color: colors.bad },
  actions: { gap: spacing.sm, marginTop: spacing.md },
  hint: { fontSize: 12, color: colors.muted, textAlign: "center", marginTop: 4 }
}));
