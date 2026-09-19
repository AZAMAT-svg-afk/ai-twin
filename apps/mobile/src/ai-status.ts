import type { Snapshot } from "@twin/core";
import type { Copy } from "./i18n";

/** Availability describes the model, independently of a particular fallback reply. */
export function aiPresentation(
  state: Pick<Snapshot, "ai" | "provider">,
  t: Copy,
) {
  const status = state.ai?.status ??
    (state.provider === "remote" ? "ready" : "unconfigured");
  const ollama = state.ai?.engine === "ollama";
  const ready = status === "ready";
  const label = ready
    ? (ollama ? t.ollamaMode : t.remoteMode)
    : (status === "unavailable" ? t.aiUnavailable : t.localMode);
  const title = ready
    ? (ollama ? t.ollamaTitle : t.remoteMode)
    : (status === "unavailable" ? t.aiUnavailable : t.localTitle);
  const body = ready
    ? (ollama ? t.ollamaBody : t.aiReadyBody)
    : status === "unavailable"
      ? (ollama ? t.ollamaUnavailableBody : t.aiUnavailableBody)
      : t.localBody;
  return { ready, ollama, label, title, body };
}
