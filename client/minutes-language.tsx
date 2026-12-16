import { View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { minutesOutput, minutesRecognition, type MinutesLanguage } from "../shared/minutes-language";
import { SelectField } from "./rnr/select";
import { messages } from "./strings";
import { useFieldLayout, type Theme } from "./ui";

const recognition = { en: "minutesLangEnglish", zh: "minutesLangChinese", auto: "minutesLangAuto" } as const;
const output = { english: "minutesLangEnglish", simplified: "minutesLangSimplified", traditional: "minutesLangTraditional",
  original: "minutesLangOriginal" } as const;

export function MinutesLanguageFields({ theme, value, disabled, onChange }: {
  theme: Theme; value: MinutesLanguage; disabled?: boolean; onChange(value: MinutesLanguage): void;
}) {
  const { t } = useTranslation(messages);
  const { narrow, onLayout } = useFieldLayout();
  return <View onLayout={onLayout} testID="minutes-language-fields">
    <View style={{ flexDirection: narrow ? "column" : "row", gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <SelectField theme={theme} label={t("minutesRecognition")} value={value.recognition} disabled={disabled}
          choices={minutesRecognition.options.map((option) => ({ value: option, label: t(recognition[option]) }))}
          onChange={(recognition) => onChange({ ...value, recognition })} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <SelectField theme={theme} label={t("minutesOutputLanguage")} value={value.output} disabled={disabled}
          choices={minutesOutput.options.map((option) => ({ value: option, label: t(output[option]) }))}
          onChange={(output) => onChange({ ...value, output })} />
      </View>
    </View>
  </View>;
}
