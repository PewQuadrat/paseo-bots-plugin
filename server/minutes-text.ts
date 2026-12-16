import { Converter as traditionalToChinese } from "opencc-js/t2cn";
import { Converter as simplifiedToChinese } from "opencc-js/cn2t";
import type { MinutesLanguage } from "../shared/minutes-language.ts";

const toSimplified = traditionalToChinese({ from: "t", to: "cn" });
const toTraditional = simplifiedToChinese({ from: "cn", to: "tw" });
const protectedText = new RegExp([
  "(?<=^|\\n)(?:`{3,}|~{3,})[\\s\\S]*?(?<=\\n)(?:`{3,}|~{3,})(?=\\n|$)",
  "`+[^`\\n]+`+",
  String.raw`(?:https?|ssh|file|sftp|mailto):[^\s"'<>{}\[\]` + "`" + String.raw`，。！？、；：）)]+`,
  String.raw`["“'][^"'“”\n]*(?:[/\\]|\.[a-zA-Z])[^"'“”\n]*["”']`,
  String.raw`(?:[a-zA-Z]:[/\\]|(?:\.{1,2}|~)?/|\\\\)[^\s"'<>{}\[\]` + "`" + String.raw`，。！？、；：）)]+`,
  String.raw`(?<![\p{L}\p{N}_.@-])(?:[\p{L}\p{N}_.@-]+(?:[/\\][\p{L}\p{N}_.@-]+)+|[\p{L}\p{N}_@-]+\.[a-zA-Z][a-zA-Z0-9]{0,9}\b)`,
  String.raw`^[ \t]*(?:(?:const|let|var|function|class|def|import|export)\s+|[\p{L}_$][\p{L}\p{N}_$]*\s*=[^=])[^\n]+`,
].join("|"), "gmu");

function convertTranscript(text: string, convert: (value: string) => string) {
  if (!/\p{Script=Han}/u.test(text)) return text;
  let end = 0;
  let converted = "";
  for (const match of text.matchAll(protectedText)) {
    converted += convert(text.slice(end, match.index)) + match[0];
    end = match.index + match[0].length;
  }
  return converted + convert(text.slice(end));
}

export function simplifyTranscript(text: string) {
  return convertTranscript(text, toSimplified);
}

export function transcriptForOutput(text: string, output: MinutesLanguage["output"]) {
  if (output === "simplified") return simplifyTranscript(text);
  if (output === "traditional") return convertTranscript(text, toTraditional);
  return text;
}
