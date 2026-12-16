import { z } from "zod";

export const minutesRecognition = z.enum(["en", "zh", "auto"]);
export const minutesOutput = z.enum(["english", "simplified", "traditional", "original"]);
export const minutesLanguage = z.object({ recognition: minutesRecognition, output: minutesOutput });
export type MinutesLanguage = z.infer<typeof minutesLanguage>;
export const defaultMinutesLanguage: MinutesLanguage = { recognition: "en", output: "english" };
