import { useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, View } from "react-native";
import type { Bot } from "../shared/bots";
import { useAssistantData, type AssistantData } from "./data";
import { botOrderKey } from "./sidebar-order";
import { Button, ModalText, Portrait, Status, row, useUiMetrics, type Theme } from "./ui";

export function ArchivedBotsButton({ theme, t, bots, onPress }: {
  theme: Theme; t: AssistantData["t"]; bots: readonly Bot[]; onPress(): void;
}) {
  const unread = bots.flatMap((bot) => bot.unread ?? []);
  const failed = unread.some((result) => result.failed);
  return <View>
    <Button theme={theme} compact iconOnly label={`${t("archivedBots")} (${bots.length})`} icon="Archive" onPress={onPress} />
    {unread.length > 0 && <View testID="paseo-bots-archived-unread" accessible accessibilityLabel={t(failed ? "botFailed" : "botFinished")}
      pointerEvents="none" style={{ position: "absolute", top: 4, right: 4, width: 6, height: 6, borderRadius: 3,
        backgroundColor: failed ? theme.colors.statusDanger : theme.colors.statusSuccess }} />}
  </View>;
}

export function ArchivedBots({ theme, bots, hostId, isUnavailable, onSettings, onClose }: {
  theme: Theme; bots: readonly Bot[]; hostId: string; isUnavailable(bot: Bot): boolean; onSettings(bot: Bot): void; onClose(): void;
}) {
  const { t, change, error, pending, pendingInput } = useAssistantData();
  const toast = useToast();
  const { target } = useUiMetrics();
  async function restore(bot: Bot) {
    const last = bots.length === 1;
    const result = await change({ op: "restore", id: bot.id, hostId: bot.hostId });
    if (!result) return;
    if (result.unresumedTaskCount) toast.error(t("restoredTasksFailed", { count: result.unresumedTaskCount }));
    if (last) onClose();
  }
  return <View style={{ gap: 4 }}>
    {bots.map((bot) => {
      const unavailable = isUnavailable(bot);
      const restoring = pendingInput?.op === "restore" && pendingInput.id === bot.id && pendingInput.hostId === bot.hostId;
      return <View key={botOrderKey(bot, hostId)} style={{ ...row, opacity: unavailable ? 0.45 : 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={bot.name + " · " + t(unavailable ? "offline" : "settings")}
          disabled={unavailable} onPress={() => onSettings(bot)}
          style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
            ...row, flex: 1, minWidth: 0, gap: 12, minHeight: Math.max(44, target), paddingHorizontal: 8, borderRadius: 8,
            backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
          })}>
          <Portrait bot={bot} size={30} />
          <View style={{ flex: 1, minWidth: 0 }}><ModalText theme={theme} numberOfLines={1}>{bot.name}</ModalText></View>
        </Pressable>
        <Button theme={theme} label={t("restoreBot")} accessibleLabel={bot.name + " · " + t("restoreBot")} icon="ArchiveRestore"
          disabled={unavailable || pending} busy={restoring} onPress={() => void restore(bot)} />
      </View>;
    })}
    <Status theme={theme} text={error} />
  </View>;
}
