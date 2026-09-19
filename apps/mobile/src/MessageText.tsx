import React from "react";
import { Platform, View } from "react-native";
import { C, T } from "./ui";

const mono = Platform.OS === "ios" ? "Menlo" : "monospace";

/** Render the model's common text formatting without HTML or executable content. */
export function MessageText({ text }: { text: string }) {
  return <View style={{ gap: 10, minWidth: 0 }}>
    {text.split(/(```[\s\S]*?```)/g).filter(Boolean).map((part, index) => {
      if (part.startsWith("```")) {
        const code = part.slice(3, -3).replace(/^[a-zA-Z0-9_+-]*\r?\n/, "").replace(/\n$/, "");
        return <View key={index} style={{ backgroundColor: C.bg, borderRadius: 12, padding: 12 }}>
          <T selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 21 }}>{code}</T>
        </View>;
      }
      return <T key={index} selectable style={{ fontSize: 15, lineHeight: 25 }}>
        {part.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((span, item) =>
          span.startsWith("**") && span.endsWith("**")
            ? <T key={item} style={{ fontWeight: "700" }}>{span.slice(2, -2)}</T>
            : span.startsWith("`") && span.endsWith("`")
              ? <T key={item} style={{ fontFamily: mono }}>{span.slice(1, -1)}</T>
              : span,
        )}
      </T>;
    })}
  </View>;
}
