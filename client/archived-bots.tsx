import { useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { Bot } from "../shared/bots";
import { useAssistantData, type AssistantData } from "./data";
import { botOrderKey } from "./sidebar-order";
import { Button, ModalText, Portrait, Status, TextAction, row, useUiMetrics, type Theme } from "./ui";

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
  const { t, locale, change, error, pending, pendingInput } = useAssistantData();
  const toast = useToast();
  const { target } = useUiMetrics();
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  async function restore(bot: Bot) {
    const last = bots.length === 1;
    const result = await change({ op: "restore", id: bot.id, hostId: bot.hostId });
    if (!result) return;
    if (result.unresumedTaskCount) toast.error(t("restoredTasksFailed", { count: result.unresumedTaskCount }));
    if (last) onClose();
  }
  return <View>
    {bots.map((bot, index) => {
      const unavailable = isUnavailable(bot);
      const restoring = pendingInput?.op === "restore" && pendingInput.id === bot.id && pendingInput.hostId === bot.hostId;
      const date = Date.parse(bot.archivedAt ?? "");
      const archivedOn = Number.isFinite(date) ? t("botArchivedOn", { date: dateFormat.format(date) }) : t("archivedBots");
      const detail = unavailable ? [bot.hostLabel, t("offline")].filter(Boolean).join(" · ") : archivedOn;
      const key = botOrderKey(bot, hostId);
      return <View key={key}
        onPointerEnter={({ nativeEvent }) => { if (nativeEvent.pointerType !== "touch") setHoveredKey(key); }}
        onPointerLeave={() => setHoveredKey(null)}
        style={{ ...row, borderRadius: 8, backgroundColor: !unavailable && hoveredKey === key ? theme.colors.surface2 : "transparent" }}>
        {index > 0 && <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 54, right: 8,
          height: 1, backgroundColor: theme.colors.border }} />}
        <Pressable accessibilityRole="button" accessibilityLabel={[bot.name, detail, !unavailable && t("settings")].filter(Boolean).join(" · ")}
          disabled={unavailable} onPress={() => onSettings(bot)}
          style={({ pressed }) => ({
            ...row, flex: 1, minWidth: 0, gap: 12, minHeight: Math.max(64, target), paddingHorizontal: 8, paddingVertical: 8, borderRadius: 8,
            backgroundColor: pressed ? theme.colors.surface2 : "transparent",
          })}>
          <Portrait bot={bot} size={34} />
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <ModalText theme={theme} strong numberOfLines={1}>{bot.name}</ModalText>
            <ModalText theme={theme} size="caption" muted numberOfLines={1}>{detail}</ModalText>
          </View>
        </Pressable>
        {!unavailable && <View style={{ paddingHorizontal: 8 }}>
          <TextAction theme={theme} label={t(restoring ? "restoringBot" : "restoreBot")}
            accessibleLabel={bot.name + " · " + t(restoring ? "restoringBot" : "restoreBot")}
            disabled={pending} busy={restoring} onPress={() => void restore(bot)} />
        </View>}
      </View>;
    })}
    <Status theme={theme} text={error} />
  </View>;
}
