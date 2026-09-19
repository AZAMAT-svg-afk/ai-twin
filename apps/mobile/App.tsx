import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { Category, Memory, Snapshot } from "@twin/core";
import { categories } from "@twin/core";
import {
  ApiError,
  cache,
  DEFAULT_SERVER,
  getServerAddress,
  getSessionGeneration,
  request,
  restoreSession,
  restoreServerAddress,
  setServerAddress,
  setSession,
  testServerConnection,
} from "./src/api";
import { isLocalServer, normalizeServerAddress } from "./src/server-address";
import { dictionaries, type Copy, type Locale } from "./src/i18n";
import { aiPresentation } from "./src/ai-status";
import { MessageText } from "./src/MessageText";
import {
  Badge,
  Button,
  C,
  Card,
  EmptyState,
  Field,
  Icon,
  SectionTitle,
  T,
} from "./src/ui";
import { Twin, type TwinState } from "./src/Twin";

type Tab = "home" | "chat" | "predict" | "memories" | "mirror";
type Sheet =
  | null
  | "question"
  | "memory"
  | "addMemory"
  | "metric"
  | "provider"
  | "privacy"
  | "goals"
  | "relationships"
  | "help"
  | "deleteAccount"
  | "clearChat"
  | "profile"
  | "timeline";
type AuthResult = { token: string; snapshot: Snapshot };
const pct = (value: number) => `${Math.round(value)}%`;
const newest = <T extends { createdAt: string }>(list: T[]) =>
  [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export default function App() {
  return (
    <SafeAreaProvider>
      <TwinApp />
    </SafeAreaProvider>
  );
}

function TwinApp() {
  const [state, setState] = useState<Snapshot | null>(null);
  const [locale, setLocale] = useState<Locale>("ru");
  const [initial, setInitial] = useState(true);
  const [offline, setOffline] = useState(false);
  const [offlineEnabled, setOfflineEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingChat, setPendingChat] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("home");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [serverOpen, setServerOpen] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [memoryId, setMemoryId] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [auth, setAuth] = useState<"welcome" | "register" | "login">("welcome");
  const [reveal, setReveal] = useState(false);
  const [systemReduced, setSystemReduced] = useState(false);
  const [pulse, setPulse] = useState<TwinState>("IDLE");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewEpoch = useRef(0);
  const actionLock = useRef(false);
  const { width } = useWindowDimensions();
  const wide = width >= 1000;
  const t = dictionaries[locale];
  const ai = state ? aiPresentation(state, t) : null;
  const reduced = systemReduced || !!state?.privacy.reducedMotion;
  const announce = useCallback((text: string) => {
    setNotice(text);
    AccessibilityInfo.announceForAccessibility(text);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(id);
  }, [notice]);
  const accept = useCallback((data: Snapshot) => {
    setState(data);
    setLocale(data.profile.locale);
    setOffline(false);
    void cache.write(data).catch(() => {});
  }, []);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (alive) setSystemReduced(v);
    });
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setSystemReduced,
    );
    (async () => {
      try {
        await restoreServerAddress();
        setOfflineEnabled(await cache.enabled());
        const token = await restoreSession();
        if (token) {
          try {
            const data = await request();
            if (alive) accept(data);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              await setSession(null);
            } else {
              const saved = await cache.read();
              if (saved && alive) {
                setState(saved);
                setLocale(saved.profile.locale);
                setOffline(true);
              } else if (alive) {
                announce(connectionFailure(err, dictionaries.ru) || dictionaries.ru.errorBody);
              }
            }
          }
        }
      } catch {
        if (alive) announce(dictionaries.ru.errorBody);
      } finally {
        if (alive) setInitial(false);
      }
    })();
    return () => {
      alive = false;
      sub.remove();
    };
  }, [accept, announce]);
  useEffect(() => {
    return () => {
      void Speech.stop();
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function learn() {
    setPulse("LEARNING");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setPulse("IDLE"), 2100);
    if (state?.privacy.haptics && Platform.OS !== "web")
      void Haptics.notificationAsync(
        Haptics.NotificationFeedbackType.Success,
      ).catch(() => {});
  }
  async function mutate(
    path: string,
    method = "POST",
    body?: unknown,
  ): Promise<Snapshot | null> {
    if (actionLock.current) return null;
    if (offline) {
      announce(t.offlineWrite);
      return null;
    }
    const epoch = viewEpoch.current;
    const generation = getSessionGeneration();
    const current = () =>
      epoch === viewEpoch.current && generation === getSessionGeneration();
    actionLock.current = true;
    setBusy(true);
    if (path === "/chat" && method === "POST") {
      const question = (body as { text?: unknown } | undefined)?.text;
      if (typeof question === "string") setPendingChat(question);
    }
    try {
      const data = await request(path, method, body);
      if (!current()) return null;
      accept(data);
      learn();
      return data;
    } catch (err) {
      if (!current()) return null;
      if (err instanceof ApiError && err.status === 401) {
        viewEpoch.current++;
        await setSession(null);
        setState(null);
        setSheet(null);
        setOfflineEnabled(false);
        setAuth("login");
        announce(t.sessionExpired);
        actionLock.current = false;
        setBusy(false);
        setPendingChat(null);
      } else
        announce(
          err instanceof ApiError && err.code === "AI_BUSY"
            ? t.aiBusy
            : err instanceof ApiError && err.code === "CHAT_BUSY"
              ? t.chatBusy
            : err instanceof ApiError && err.code === "CHAT_CLEARED"
              ? t.chatCleared
              : err instanceof ApiError && err.status === 409
                ? t.errorConflict
                : connectionFailure(err, t) || t.errorBody,
        );
      return null;
    } finally {
      if (current()) {
        actionLock.current = false;
        setBusy(false);
        setPendingChat(null);
      }
    }
  }
  async function authenticate(
    kind: "register" | "login" | "demo",
    body: unknown,
  ) {
    if (actionLock.current) return;
    const epoch = ++viewEpoch.current;
    actionLock.current = true;
    setBusy(true);
    try {
      const result = await request<AuthResult>(`/auth/${kind}`, "POST", body);
      if (epoch !== viewEpoch.current) return;
      await setSession(result.token);
      if (epoch !== viewEpoch.current) return;
      setOfflineEnabled(false);
      accept(result.snapshot);
      setTab("home");
      setReveal(false);
    } catch (err) {
      if (epoch === viewEpoch.current) {
        const problem = connectionFailure(err, t);
        announce(problem || (kind === "demo" ? t.errorBody : t.authError));
        if (problem) {
          setConnectionError(problem);
          setServerOpen(true);
        }
      }
    } finally {
      if (epoch === viewEpoch.current) {
        actionLock.current = false;
        setBusy(false);
      }
    }
  }
  async function logout() {
    viewEpoch.current++;
    const revoke = !offline
      ? request("/auth/logout", "POST").catch(() => {})
      : Promise.resolve();
    const clear = setSession(null);
    setState(null);
    setSheet(null);
    setAuth("welcome");
    setTab("home");
    setOffline(false);
    setOfflineEnabled(false);
    setMemoryDraft("");
    setMemoryId(null);
    setNotice("");
    actionLock.current = false;
    setBusy(false);
    setPendingChat(null);
    void Speech.stop();
    try {
      await clear;
    } catch {
      announce(t.errorBody);
    }
    await revoke;
  }
  function openMemory(id: string) {
    setMemoryId(id);
    setSheet("memory");
  }
  function openServerSettings() {
    setConnectionError("");
    setServerOpen(true);
  }
  async function changeServer(value: string) {
    const next = value.trim() ? normalizeServerAddress(value) : DEFAULT_SERVER;
    if (next === getServerAddress()) {
      setServerOpen(false);
      return;
    }
    viewEpoch.current++;
    // Changing servers is also a local sign-out. Pending requests cannot restore
    // a profile, cache, or draft belonging to the previous server.
    const save = setServerAddress(value);
    setState(null);
    setSheet(null);
    setAuth("welcome");
    setTab("home");
    setOffline(false);
    setOfflineEnabled(false);
    setMemoryDraft("");
    setMemoryId(null);
    setPendingChat(null);
    actionLock.current = false;
    setBusy(false);
    void Speech.stop();
    await save;
    setServerOpen(false);
    announce(t.serverSaved);
  }
  const context = {
    state: state!,
    t,
    locale,
    busy,
    pendingChat,
    offline,
    mutate,
    openMemory,
    open: (value: Sheet) => setSheet(value),
    announce,
  };

  return (
    <SafeAreaView style={s.safe} edges={["top", "left", "right", "bottom"]}>
      <StatusBar style="light" />
      {initial ? (
        <View style={s.loading}>
          <Twin size={190} state="THINKING" reducedMotion={reduced} />
          <T muted>{t.loading}</T>
        </View>
      ) : !state ? (
        <ScrollView
          contentContainerStyle={s.authScroll}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[s.authTop, { flexWrap: "wrap", gap: 8 }]}>
            <Brand t={t} />
            <View style={[s.row, { flexWrap: "wrap", justifyContent: "flex-end" }]}>
            <Button
              title={t.serverSettings}
              variant="ghost"
              onPress={openServerSettings}
              icon={<Icon name="globe" size={16} />}
            />
            <Button
              title={locale === "ru" ? "EN" : "RU"}
              variant="ghost"
              onPress={() => setLocale(locale === "ru" ? "en" : "ru")}
            />
            </View>
          </View>
          {auth === "welcome" ? (
            <View style={[s.welcome, wide && s.welcomeWide]}>
              <View style={s.welcomeWords}>
                <Kicker>{t.welcomeKicker}</Kicker>
                <T style={[s.welcomeTitle, !wide && { fontSize: 48 }]}>
                  {t.welcomeTitle}
                </T>
                <T style={s.welcomeBody} muted>
                  {t.welcomeBody}
                </T>
                <View style={{ gap: 12, marginTop: 34, maxWidth: 350 }}>
                  <Button
                    title={t.createTwin}
                    onPress={() => setAuth("register")}
                    icon={<Icon name="arrow" size={18} color={C.bg} />}
                  />
                  <Button
                    title={t.exploreDemo}
                    variant="secondary"
                    loading={busy}
                    onPress={() => authenticate("demo", { locale })}
                  />
                  <Button
                    title={t.haveAccount}
                    variant="ghost"
                    onPress={() => setAuth("login")}
                  />
                </View>
                <View style={[s.row, { marginTop: 32 }]}>
                  <Icon name="shield" size={15} color={C.muted} />
                  <T muted style={{ fontSize: 12 }}>
                    {t.privateByDesign}
                  </T>
                </View>
              </View>
              <View style={s.welcomeArt}>
                <Twin
                  size={wide ? 500 : 300}
                  state="CURIOUS"
                  reducedMotion={reduced}
                />
                <T style={s.artCaption}>{t.tagline}</T>
              </View>
            </View>
          ) : (
            <AuthForm
              kind={auth}
              t={t}
              busy={busy}
              onBack={() => setAuth("welcome")}
              onSubmit={(body) => authenticate(auth, { ...body, locale })}
            />
          )}
        </ScrollView>
      ) : !state.profile.onboarded ? (
        <ScrollView
          contentContainerStyle={s.onboarding}
          keyboardShouldPersistTaps="handled"
        >
          <View style={s.onboardingTop}>
            <Brand t={t} />
            <Button
              title={t.skip}
              variant="ghost"
              onPress={() => setReveal(true)}
            />
          </View>
          {reveal || state.answers.length >= 3 ? (
            <View style={s.reveal}>
              <Twin size={260} state="LEARNING" reducedMotion={reduced} />
              <T style={s.revealTitle}>{t.revealTitle}</T>
              <T muted style={s.subtitle}>
                {t.revealBody}
              </T>
              <View style={{ gap: 10, width: "100%", marginVertical: 28 }}>
                {state.memories
                  .filter((m) => m.active)
                  .slice(0, 3)
                  .map((m) => (
                    <Card key={m.id}>
                      <View style={s.row}>
                        <Icon name="sparkles" size={17} />
                        <T style={{ flex: 1 }}>{m.text}</T>
                      </View>
                    </Card>
                  ))}
                {!state.memories.length && <T muted>{t.revealEmpty}</T>}
              </View>
              <Button
                title={t.meetTwin}
                loading={busy}
                onPress={() => mutate("/profile", "PATCH", { onboarded: true })}
              />
            </View>
          ) : (
            <View style={s.questionOnboard}>
              <Kicker>{t.onboardingKicker}</Kicker>
              <T style={s.pageTitle}>{t.onboardingTitle}</T>
              <T muted style={s.subtitle}>
                {t.onboardingBody}
              </T>
              <View style={{ marginTop: 28 }}>
                <QuestionFlow {...context} onboarding reduced={reduced} />
              </View>
            </View>
          )}
        </ScrollView>
      ) : (
        <View style={s.app}>
          {wide && (
            <View style={s.sidebar}>
              <View style={s.sidebarMark}>
                <Icon name="sparkles" size={29} />
              </View>
              <View style={{ gap: 16 }}>
                {(
                  ["home", "chat", "predict", "memories", "mirror"] as Tab[]
                ).map((key) => (
                  <NavItem
                    key={key}
                    name={key}
                    active={tab === key}
                    t={t}
                    vertical
                    onPress={() => setTab(key)}
                  />
                ))}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.profile}
                onPress={() => setSheet("profile")}
                style={s.sidebarProfile}
              >
                <T style={{ fontWeight: "700", color: C.bg }}>
                  {state.profile.name.slice(0, 1).toUpperCase()}
                </T>
              </Pressable>
            </View>
          )}
          <View style={s.main}>
            <View style={[s.topbar, wide && { paddingHorizontal: 44 }]}>
              <Brand t={t} />
              <View style={s.row}>
                {state.profile.demo && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => announce(t.demoDescription)}
                  >
                    <Badge accent>{width < 480 ? t.demoShort : t.demo}</Badge>
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.connection}
                  style={[s.status, width < 360 && { display: "none" }]}
                  onPress={() => setSheet("provider")}
                >
                  <View
                    style={[
                      s.statusDot,
                      (offline || !ai?.ready) && { backgroundColor: C.muted },
                    ]}
                  />
                  {width > 480 && (
                    <T style={{ fontSize: 12, color: C.muted }}>
                      {offline ? t.offline : ai?.label}
                    </T>
                  )}
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.settings}
                  onPress={() => setSheet("profile")}
                  style={s.iconButton}
                >
                  <Icon name="settings" size={20} color={C.muted} />
                </Pressable>
              </View>
            </View>
            {offline && (
              <Pressable
                style={s.offlineBanner}
                accessibilityRole="button"
                onPress={async () => {
                  if (actionLock.current) return;
                  const epoch = viewEpoch.current;
                  const generation = getSessionGeneration();
                  actionLock.current = true;
                  setBusy(true);
                  try {
                    const data = await request();
                    if (
                      epoch === viewEpoch.current &&
                      generation === getSessionGeneration()
                    )
                      accept(data);
                  } catch {
                    if (epoch === viewEpoch.current) announce(t.errorBody);
                  } finally {
                    if (epoch === viewEpoch.current) {
                      actionLock.current = false;
                      setBusy(false);
                    }
                  }
                }}
              >
                <T style={{ fontSize: 12, color: C.accent }}>
                  {t.offline} · {t.retry}
                </T>
              </Pressable>
            )}
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
              <ScrollView
                key={tab}
                contentContainerStyle={[s.page, wide && s.pageWide]}
                keyboardShouldPersistTaps="handled"
              >
                {tab === "home" && (
                  <Home
                    {...context}
                    wide={wide}
                    reduced={reduced}
                    pulse={busy ? "THINKING" : pulse}
                    navigate={setTab}
                  />
                )}
                {tab === "chat" && (
                  <Chat
                    {...context}
                    reduced={reduced}
                    remember={(text) => {
                      setMemoryDraft(text);
                      setSheet("addMemory");
                    }}
                  />
                )}
                {tab === "predict" && (
                  <Predict {...context} reduced={reduced} />
                )}
                {tab === "memories" && <Memories {...context} />}
                {tab === "mirror" && <Mirror {...context} />}
              </ScrollView>
            </KeyboardAvoidingView>
            {!wide && (
              <View style={s.bottomNav}>
                {(
                  ["home", "chat", "predict", "memories", "mirror"] as Tab[]
                ).map((key) => (
                  <NavItem
                    key={key}
                    name={key}
                    active={tab === key}
                    t={t}
                    onPress={() => setTab(key)}
                  />
                ))}
              </View>
            )}
          </View>
        </View>
      )}
      {state && (
        <Modal
          visible={!!sheet}
          transparent
          animationType={reduced ? "none" : "fade"}
          onRequestClose={() => setSheet(null)}
        >
          <View style={s.modalWrap}>
            <Pressable
              style={s.scrim}
              accessible={false}
              focusable={false}
              importantForAccessibility="no-hide-descendants"
              onPress={() => setSheet(null)}
            />
            <View
              style={s.sheet}
              accessibilityViewIsModal
              accessibilityLabel={
                sheet
                  ? {
                      question: t.nextQuestion,
                      memory: t.memoryDetail,
                      addMemory: t.addMemory,
                      metric: t.metricInfo,
                      provider: t.connection,
                      privacy: t.privacy,
                      goals: t.goals,
                      relationships: t.relationships,
                      help: t.help,
                      deleteAccount: t.deleteAccount,
                      clearChat: t.clearChat,
                      profile: t.profile,
                      timeline: t.timeline,
                    }[sheet]
                  : undefined
              }
            >
              <View style={s.sheetHandle} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.close}
                onPress={() => setSheet(null)}
                style={s.sheetClose}
              >
                <Icon name="close" size={22} />
              </Pressable>
              <ScrollView
                contentContainerStyle={s.sheetContent}
                keyboardShouldPersistTaps="handled"
              >
                {sheet === "question" && (
                  <QuestionFlow {...context} reduced={reduced} />
                )}
                {sheet === "metric" && (
                  <Info
                    title={t.metricTitle}
                    text={t.metricBody}
                    icon="mirror"
                  />
                )}
                {sheet === "provider" && (
                  <View style={{ gap: 20 }}>
                    <Info
                      title={offline ? t.offline : ai!.title}
                      text={offline ? t.offlineWrite : ai!.body}
                      icon="sparkles"
                    />
                    {!!state.ai?.model && (
                      <T muted style={{ fontSize: 13 }}>
                        {t.aiModel}: {state.ai.model}
                      </T>
                    )}
                    <Button
                      title={t.checkConnection}
                      variant="secondary"
                      loading={busy}
                      disabled={offline}
                      onPress={() => mutate("/state", "GET")}
                    />
                    <Button
                      title={t.serverSettings}
                      variant="ghost"
                      onPress={() => {
                        setSheet(null);
                        openServerSettings();
                      }}
                    />
                  </View>
                )}
                {sheet === "help" && (
                  <Info title={t.helpTitle} text={t.helpBody} icon="leaf" />
                )}
                {sheet === "memory" && (
                  <MemoryDetail
                    {...context}
                    memory={state.memories.find((m) => m.id === memoryId)}
                    onClose={() => setSheet(null)}
                  />
                )}
                {sheet === "addMemory" && (
                  <MemoryForm
                    {...context}
                    initial={memoryDraft}
                    onClose={() => {
                      setSheet(null);
                      setMemoryDraft("");
                    }}
                  />
                )}
                {sheet === "profile" && (
                  <Profile {...context} logout={logout} />
                )}
                {sheet === "privacy" && (
                  <Privacy
                    {...context}
                    offlineEnabled={offlineEnabled}
                    setOffline={async (value) => {
                      await cache.enable(value);
                      setOfflineEnabled(value);
                      if (value) await cache.write(state);
                    }}
                  />
                )}
                {sheet === "goals" && <Goals {...context} />}
                {sheet === "relationships" && <People {...context} />}
                {sheet === "timeline" && <Timeline {...context} />}
                {sheet === "clearChat" && (
                  <View style={{ gap: 22 }}>
                    <Info
                      title={t.clearChat}
                      text={t.clearChatBody}
                      icon="trash"
                    />
                    <Button
                      title={t.delete}
                      variant="danger"
                      loading={busy}
                      onPress={async () => {
                        if (await mutate("/chat", "DELETE"))
                          setSheet("privacy");
                      }}
                    />
                  </View>
                )}
                {sheet === "deleteAccount" && (
                  <View style={{ gap: 22 }}>
                    <Info
                      title={t.deleteAccount}
                      text={t.deleteAccountBody}
                      icon="shield"
                    />
                    <Button
                      title={t.confirmDelete}
                      variant="danger"
                      loading={busy}
                      onPress={async () => {
                        if (actionLock.current) return;
                        const epoch = viewEpoch.current;
                        actionLock.current = true;
                        setBusy(true);
                        try {
                          await request("/account", "DELETE", {
                            confirmation: "DELETE",
                          });
                          if (epoch !== viewEpoch.current) return;
                          viewEpoch.current++;
                          await setSession(null);
                          setState(null);
                          setSheet(null);
                          setAuth("welcome");
                          setTab("home");
                          setOfflineEnabled(false);
                          setMemoryDraft("");
                          setMemoryId(null);
                          setNotice("");
                        } catch {
                          announce(t.errorBody);
                        } finally {
                          actionLock.current = false;
                          setBusy(false);
                        }
                      }}
                    />
                    <Button
                      title={t.cancel}
                      variant="ghost"
                      onPress={() => setSheet("privacy")}
                    />
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
      <Modal
        visible={serverOpen}
        transparent
        animationType={reduced ? "none" : "fade"}
        onRequestClose={() => setServerOpen(false)}
      >
        <View style={s.modalWrap}>
          <Pressable style={s.scrim} accessible={false} onPress={() => setServerOpen(false)} />
          <View style={s.sheet} accessibilityViewIsModal accessibilityLabel={t.serverSettings}>
            <ScrollView contentContainerStyle={s.sheetContent} keyboardShouldPersistTaps="handled">
              {serverOpen && (
                <ServerConnection
                  t={t}
                  signedIn={!!state}
                  initialError={connectionError}
                  onSave={changeServer}
                  onClose={() => setServerOpen(false)}
                />
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
      {!!notice && (
        <Pressable
          onPress={() => setNotice("")}
          style={s.toast}
          accessibilityRole="alert"
        >
          <Icon name="info" size={18} />
          <T style={{ flex: 1, fontSize: 13 }}>{notice}</T>
          <Icon name="close" size={16} />
        </Pressable>
      )}
    </SafeAreaView>
  );
}

type Context = {
  state: Snapshot;
  t: Copy;
  locale: Locale;
  busy: boolean;
  pendingChat: string | null;
  offline: boolean;
  mutate: (
    path: string,
    method?: string,
    body?: unknown,
  ) => Promise<Snapshot | null>;
  openMemory: (id: string) => void;
  open: (sheet: Sheet) => void;
  announce: (text: string) => void;
};
function connectionFailure(error: unknown, t: Copy) {
  if (!(error instanceof ApiError)) return "";
  if (error.code === "SERVER_NOT_CONFIGURED") return t.serverMissing;
  if (error.code === "SERVER_TIMEOUT") return t.serverTimeout;
  if (error.code === "SERVER_UNREACHABLE") return t.serverUnreachable;
  if (error.code === "INVALID_SERVER_RESPONSE") return t.serverInvalidResponse;
  return "";
}

function ServerConnection({ t, signedIn, initialError, onSave, onClose }: {
  t: Copy;
  signedIn: boolean;
  initialError: string;
  onSave: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const [address, setAddress] = useState(getServerAddress());
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState(initialError);
  const [success, setSuccess] = useState(false);
  const inputVersion = useRef(0);
  let normalized = "";
  let local = false;
  try {
    normalized = normalizeServerAddress(address);
    local = isLocalServer(new URL(normalized).hostname);
  } catch { /* The field remains editable until a valid URL is supplied. */ }
  function edit(value: string) {
    inputVersion.current++;
    setAddress(value);
    setFeedback("");
    setSuccess(false);
  }
  async function check() {
    const version = inputVersion.current;
    setWorking(true);
    setFeedback("");
    try {
      const health = await testServerConnection(address);
      if (version !== inputVersion.current) return;
      setSuccess(true);
      setFeedback(health.ai?.status === "ready" ? t.serverAiReady : t.serverReachable);
    } catch (error) {
      if (version !== inputVersion.current) return;
      setSuccess(false);
      setFeedback(connectionFailure(error, t) || t.serverInvalidUrl);
    } finally { setWorking(false); }
  }
  return (
    <View style={{ gap: 20 }}>
      <T accessibilityRole="header" style={{ fontSize: 28, fontWeight: "600" }}>{t.serverSettings}</T>
      <T muted style={{ lineHeight: 22 }}>{t.serverBody}</T>
      <Field
        label={t.serverAddress}
        placeholder="https://twin.example.com/api"
        value={address}
        onChangeText={edit}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        maxLength={2048}
      />
      {local && <T muted style={{ lineHeight: 21 }}>{t.serverLocalBody}</T>}
      {signedIn && normalized !== getServerAddress() && (
        <T muted style={{ lineHeight: 21 }}>{t.serverSignOutBody}</T>
      )}
      {!!feedback && <T accessibilityRole="alert" style={{ lineHeight: 22, color: success ? C.accent : C.danger }}>{feedback}</T>}
      <Button title={t.checkConnection} variant="secondary" disabled={!normalized} loading={working} onPress={() => void check()} />
      <Button title={t.saveServer} disabled={!normalized || working} onPress={() => {
        setWorking(true);
        void onSave(address).catch((error) => {
          setSuccess(false);
          setFeedback(connectionFailure(error, t) || t.errorBody);
        }).finally(() => setWorking(false));
      }} />
      {!!DEFAULT_SERVER && address !== DEFAULT_SERVER && <Button title={t.resetServer} variant="ghost" disabled={working} onPress={() => edit(DEFAULT_SERVER)} />}
      <Button title={t.close} variant="ghost" onPress={onClose} />
    </View>
  );
}
function Kicker({ children }: { children: React.ReactNode }) {
  return <T style={s.kicker}>{children}</T>;
}
function Brand({ t }: { t: Copy }) {
  return (
    <View style={[s.row, { gap: 10 }]}>
      <View style={s.brandGlyph}>
        <View style={s.brandLine} />
        <View
          style={[
            s.brandLine,
            { transform: [{ rotate: "-26deg" }], marginLeft: -7 },
          ]}
        />
      </View>
      <T style={s.brandText}>{t.brand}</T>
    </View>
  );
}
function PageHead({
  kicker,
  title,
  body,
}: {
  kicker: string;
  title: string;
  body?: string;
}) {
  return (
    <View style={s.pageHead}>
      <Kicker>{kicker}</Kicker>
      <T accessibilityRole="header" style={s.pageTitle}>
        {title}
      </T>
      {body && (
        <T muted style={s.subtitle}>
          {body}
        </T>
      )}
    </View>
  );
}
function NavItem({
  name,
  active,
  t,
  onPress,
  vertical,
}: {
  name: Tab;
  active: boolean;
  t: Copy;
  onPress: () => void;
  vertical?: boolean;
}) {
  const icon = {
    home: "home",
    chat: "chat",
    predict: "sparkles",
    memories: "memory",
    mirror: "mirror",
  }[name];
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={t[name]}
      onPress={onPress}
      style={[s.navItem, vertical && { width: 88 }, active && s.navActive]}
    >
      <Icon name={icon} size={21} color={active ? C.accent : C.muted} />
      <T
        style={{
          fontSize: 10,
          color: active ? C.accent : C.muted,
          fontWeight: active ? "600" : "400",
        }}
      >
        {t[name]}
      </T>
      {active && <View style={s.navDot} />}
    </Pressable>
  );
}
function AuthForm({
  kind,
  t,
  busy,
  onSubmit,
  onBack,
}: {
  kind: "register" | "login";
  t: Copy;
  busy: boolean;
  onSubmit: (body: Record<string, string>) => void;
  onBack: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return (
    <View style={s.authForm}>
      <Button title={t.back} variant="ghost" onPress={onBack} />
      <PageHead
        kicker={t.personalSpace}
        title={kind === "register" ? t.register : t.login}
        body={kind === "register" ? t.registerBody : undefined}
      />
      <View style={{ gap: 18 }}>
        {kind === "register" && (
          <Field
            label={t.name}
            value={name}
            onChangeText={setName}
            placeholder={t.namePlaceholder}
            autoComplete="name"
            maxLength={60}
          />
        )}
        <Field
          label={t.email}
          value={email}
          onChangeText={setEmail}
          placeholder={t.emailPlaceholder}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          maxLength={254}
        />
        <Field
          label={t.password}
          value={password}
          onChangeText={setPassword}
          placeholder={t.passwordHint}
          secureTextEntry
          autoComplete={
            kind === "register" ? "new-password" : "current-password"
          }
          maxLength={128}
        />
        <Button
          title={kind === "register" ? t.createTwin : t.signIn}
          loading={busy}
          disabled={
            !email.includes("@") ||
            password.length < 10 ||
            (kind === "register" && !name.trim())
          }
          onPress={() =>
            onSubmit({ name: name.trim(), email: email.trim(), password })
          }
        />
        <View style={[s.row, { justifyContent: "center" }]}>
          <Icon name="lock" size={14} color={C.muted} />
          <T muted style={{ fontSize: 11 }}>
            {t.privateByDesign}
          </T>
        </View>
      </View>
    </View>
  );
}

function Home({
  state,
  t,
  locale,
  open,
  wide,
  reduced,
  pulse,
  navigate,
  openMemory,
}: Context & {
  wide: boolean;
  reduced: boolean;
  pulse: TwinState;
  navigate: (tab: Tab) => void;
}) {
  const active = state.memories.filter(
    (m) => m.active && !state.privacy.disabledCategories.includes(m.category),
  );
  return (
    <View>
      <View style={s.homeIntro}>
        <Kicker>{t.personalSpace}</Kicker>
        <T style={s.greeting}>
          {t.greeting}, {state.profile.name}
          <T style={{ color: C.accent }}>.</T>
        </T>
      </View>
      <View style={[s.homeColumns, wide && { flexDirection: "row" }]}>
        <View style={[s.hero, wide && { flex: 1.6 }]}>
          <View style={s.heroTop}>
            <Badge>
              {state.scores.understanding < 15
                ? t.beginnerLabel
                : state.scores.understanding < 45
                  ? t.understoodLabel
                  : t.reflectLabel}
            </Badge>
            <T muted style={s.tinyMono}>
              01 / ∞
            </T>
          </View>
          <View style={[s.twinStage, !wide && { height: 235 }]}>
            <View style={s.stageHalo} />
            <Twin
              size={wide ? 390 : 265}
              state={pulse}
              reducedMotion={reduced}
              level={state.scores.understanding / 100}
            />
          </View>
          <View style={s.heroBottom}>
            <T style={[s.heroQuote, !wide && { fontSize: 28, lineHeight: 35 }]}>
              {t.homeTitle}
            </T>
            <Pressable
              style={s.understanding}
              onPress={() => open("metric")}
              accessibilityRole="button"
              accessibilityLabel={t.metricInfo}
            >
              <T style={s.percent}>
                {Math.round(state.scores.understanding)}
                <T style={s.percentSign}>%</T>
              </T>
              <View style={{ flex: 1, gap: 7 }}>
                <View style={[s.row, { justifyContent: "space-between" }]}>
                  <T style={{ fontSize: 12, color: C.muted }}>
                    {t.understanding}
                  </T>
                  <Icon name="info" size={13} color={C.muted} />
                </View>
                <View style={s.progressTrack}>
                  <View
                    style={[
                      s.progressFill,
                      { width: `${Math.max(1, state.scores.understanding)}%` },
                    ]}
                  />
                </View>
              </View>
            </Pressable>
            <Button
              title={t.talk}
              onPress={() => navigate("chat")}
              icon={<Icon name="arrow" size={18} color={C.bg} />}
            />
          </View>
        </View>
        <View style={[s.homeAside, wide && { flex: 1 }]}>
          <Kicker>{t.today}</Kicker>
          <Card style={s.dailyCard}>
            <View style={s.dailyIcon}>
              <Icon name="leaf" size={23} />
            </View>
            <T style={s.dailyTitle}>{t.nextQuestion}</T>
            <T muted style={{ lineHeight: 23 }}>
              {state.question?.text[locale] || t.nextQuestionBody}
            </T>
            <View style={{ marginTop: 24 }}>
              <Button
                title={state.question ? t.answerQuestion : t.continueChat}
                variant="secondary"
                onPress={() =>
                  state.question ? open("question") : navigate("chat")
                }
                icon={<Icon name="arrow" size={16} />}
              />
            </View>
            <View style={s.dailyDecoration} />
          </Card>
          <Pressable
            style={s.predictShortcut}
            accessibilityRole="button"
            onPress={() => navigate("predict")}
          >
            <View style={s.shortcutIcon}>
              <Icon name="sparkles" size={20} />
            </View>
            <View style={{ flex: 1, gap: 5 }}>
              <T style={{ fontSize: 16, fontWeight: "500" }}>
                {t.checkPrediction}
              </T>
              <T muted style={{ fontSize: 12 }}>
                {t.predictKicker.toLocaleLowerCase(locale)}
              </T>
            </View>
            <Icon name="arrow" size={19} color={C.muted} />
          </Pressable>
          <View style={s.latest}>
            <SectionTitle
              title={t.recent}
              action={t.explore}
              onAction={() => open("timeline")}
            />
            {newest(active)
              .slice(0, 2)
              .map((m, i) => (
                <Pressable
                  key={m.id}
                  style={s.timelineRow}
                  onPress={() => openMemory(m.id)}
                  accessibilityRole="button"
                >
                  <View style={s.timelineDot} />
                  <View style={{ flex: 1, gap: 7 }}>
                    <T
                      numberOfLines={2}
                      style={{ fontSize: 13, lineHeight: 20 }}
                    >
                      {m.text}
                    </T>
                    <T muted style={{ fontSize: 11 }}>
                      {new Date(m.createdAt).toLocaleDateString(t.dateLocale, {
                        day: "numeric",
                        month: "long",
                      })}{" "}
                      · {t[m.category]}
                    </T>
                  </View>
                </Pressable>
              ))}
            {!active.length && (
              <T muted style={{ fontSize: 13, lineHeight: 22 }}>
                {t.noHistory}
              </T>
            )}
          </View>
        </View>
      </View>
      <View style={s.footerLine}>
        <Icon name="shield" size={13} color={C.muted} />
        <T muted style={{ fontSize: 11 }}>
          {t.privateByDesign}
        </T>
        <View style={{ flex: 1 }} />
        <T muted style={{ fontSize: 11 }}>
          {t.tagline}
        </T>
      </View>
    </View>
  );
}

function QuestionFlow({
  state,
  t,
  locale,
  busy,
  mutate,
  reduced,
  onboarding,
}: Context & { reduced: boolean; onboarding?: boolean }) {
  const q = state.question;
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => setSelected(null), [q?.id]);
  if (!q)
    return <EmptyState title={t.questionEmpty} body={t.questionEmptyBody} />;
  return (
    <View style={{ gap: 22 }}>
      {!onboarding && (
        <View style={{ alignItems: "center" }}>
          <Twin
            size={130}
            state={busy ? "LEARNING" : "CURIOUS"}
            reducedMotion={reduced}
          />
        </View>
      )}
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <Badge accent>{t[q.category]}</Badge>
        {onboarding && (
          <T muted style={{ fontSize: 12 }}>
            {t.questionOf} {state.answers.length + 1} {t.outOf} 3
          </T>
        )}
      </View>
      <T accessibilityRole="header" style={s.questionTitle}>
        {q.text[locale]}
      </T>
      <View style={{ gap: 11 }}>
        {q.options.map((o, index) => (
          <Pressable
            key={o.id}
            style={[s.option, selected === o.id && s.optionSelected]}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === o.id }}
            onPress={() => setSelected(o.id)}
          >
            <View
              style={[
                s.optionLetter,
                selected === o.id && { backgroundColor: C.accent },
              ]}
            >
              <T
                style={{
                  fontSize: 12,
                  color: selected === o.id ? C.bg : C.muted,
                }}
              >
                {String.fromCharCode(65 + index)}
              </T>
            </View>
            <T style={{ flex: 1, lineHeight: 22 }}>{o.text[locale]}</T>
            {selected === o.id && <Icon name="check" size={17} />}
          </Pressable>
        ))}
      </View>
      <Button
        title={t.next}
        disabled={!selected || !state.privacy.memoryEnabled}
        loading={busy}
        onPress={() =>
          mutate("/answers", "POST", { questionId: q.id, optionId: selected })
        }
      />
      {!state.privacy.memoryEnabled && <T muted>{t.memoryDisabled}</T>}
    </View>
  );
}

function Sources({
  ids,
  state,
  t,
  openMemory,
}: Pick<Context, "state" | "t" | "openMemory"> & { ids: string[] }) {
  const memories = ids
    .map((id) =>
      state.memories.find(
        (m) =>
          m.id === id &&
          m.active &&
          !state.privacy.disabledCategories.includes(m.category),
      ),
    )
    .filter(Boolean) as Memory[];
  if (!memories.length) return null;
  return (
    <View style={{ gap: 9, marginTop: 14 }}>
      <T muted style={{ fontSize: 10, letterSpacing: 1 }}>
        {t.sources.toUpperCase()}
      </T>
      <View style={s.wrap}>
        {memories.map((m) => (
          <Pressable
            accessibilityRole="button"
            key={m.id}
            style={s.sourceChip}
            onPress={() => openMemory(m.id)}
          >
            <Icon name="memory" size={12} color={C.muted} />
            <T
              numberOfLines={1}
              style={{ fontSize: 11, color: C.muted, maxWidth: 220 }}
            >
              {m.text}
            </T>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Chat(
  ctx: Context & { reduced: boolean; remember: (text: string) => void },
) {
  const { state, t, busy, mutate, announce, reduced, remember } = ctx;
  const [draft, setDraft] = useState("");
  const [listening, setListening] = useState(false);
  const ai = aiPresentation(state, t);
  const submitted = ctx.pendingChat;
  const ready = !ctx.offline && ai.ready;
  const recognition = useRef<any>(null);
  useEffect(
    () => () => {
      recognition.current?.abort();
      void Speech.stop();
    },
    [],
  );
  async function send() {
    if (!draft.trim() || busy) return;
    const question = draft;
    const result = await mutate("/chat", "POST", { text: question.trim() });
    if (result) setDraft((current) => (current === question ? "" : current));
  }
  function voice() {
    if (listening) {
      recognition.current?.stop();
      setListening(false);
      return;
    }
    const w = globalThis as any;
    const Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (Platform.OS !== "web" || !Recognition) {
      announce(t.voiceUnsupported);
      return;
    }
    const instance = new Recognition();
    recognition.current = instance;
    instance.lang = state.profile.locale === "ru" ? "ru-RU" : "en-US";
    instance.interimResults = false;
    instance.onresult = (event: any) => {
      const text = event.results[0][0].transcript;
      setDraft((prev) => [prev, text].filter(Boolean).join(" ").slice(0, 4000));
    };
    instance.onend = () => setListening(false);
    instance.onerror = () => {
      setListening(false);
      announce(t.voiceDenied);
    };
    try {
      instance.start();
      setListening(true);
    } catch {
      announce(t.voiceDenied);
    }
  }
  const last = state.messages.filter((m) => m.role === "assistant").at(-1);
  return (
    <View style={s.narrowPage}>
      <PageHead kicker={t.chatKicker} title={t.chatTitle} body={t.chatBody} />
      <View style={[s.chatConnection, !ready && { borderColor: C.muted }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.connection}
          onPress={() => ctx.open("provider")}
          style={[s.row, { justifyContent: "space-between", minHeight: 32 }]}
        >
          <View style={[s.row, { flex: 1 }]}>
            <Icon
              name={ready ? "sparkles" : "info"}
              size={15}
              color={ready ? C.accent : C.muted}
            />
            <T
              style={{ fontSize: 13, color: ready ? C.accent : C.text, flex: 1 }}
            >
              {ctx.offline ? t.offline : ai.label}
            </T>
          </View>
          <Icon name="chevron" size={15} />
        </Pressable>
        {!ready && (
          <>
            <T muted style={{ fontSize: 13, lineHeight: 20 }}>
              {ctx.offline ? t.offlineWrite : ai.body}
            </T>
            <Button
              title={t.checkConnection}
              variant="ghost"
              disabled={busy || ctx.offline}
              onPress={() => mutate("/state", "GET")}
            />
          </>
        )}
      </View>
      {state.messages.length === 0 && !submitted ? (
        <View style={s.chatEmpty}>
          <Twin
            size={200}
            state={listening ? "LISTENING" : "IDLE"}
            reducedMotion={reduced}
          />
          <View style={{ gap: 9, width: "100%", maxWidth: 470 }}>
            {[t.chatPrompt1, t.chatPrompt2, t.chatPrompt3].map((prompt) => (
              <Pressable
                accessibilityRole="button"
                key={prompt}
                style={s.prompt}
                onPress={() => setDraft(prompt)}
              >
                <T style={{ flex: 1, fontSize: 14 }}>{prompt}</T>
                <Icon name="arrow" size={16} color={C.muted} />
              </Pressable>
            ))}
          </View>
        </View>
      ) : (
        <View style={s.messages}>
          {state.messages.map((m) => (
            <View
              key={m.id}
              style={[
                s.message,
                m.role === "user" ? s.userMessage : s.assistantMessage,
              ]}
            >
              {m.role === "assistant" && (
                <View style={[s.row, { marginBottom: 12 }]}>
                  <Icon name="sparkles" size={14} />
                  <T
                    style={{ fontSize: 10, letterSpacing: 2, color: C.accent }}
                  >
                    {t.brand}
                  </T>
                </View>
              )}
              {m.role === "assistant" ? <MessageText text={m.text} /> : (
                <T selectable style={{ fontSize: 15, lineHeight: 25 }}>{m.text}</T>
              )}
              {m.role === "assistant" && <Sources {...ctx} ids={m.memoryIds} />}
            </View>
          ))}
          {submitted && (
            <View style={[s.message, s.userMessage]}>
              <T selectable style={{ fontSize: 15, lineHeight: 25 }}>
                {submitted}
              </T>
            </View>
          )}
        </View>
      )}
      {submitted && (
        <View
          style={[s.row, { marginBottom: 20 }]}
          accessibilityLiveRegion="polite"
        >
          <Twin size={65} state="THINKING" reducedMotion={reduced} />
          <View style={{ flex: 1, gap: 5 }}>
            <T muted>{t.thinking}</T>
            {ai.ollama && (
              <T muted style={{ fontSize: 12, lineHeight: 19 }}>
                {t.thinkingLocal}
              </T>
            )}
          </View>
        </View>
      )}
      <View style={s.composer}>
        <TextInput
          accessibilityLabel={t.chatPlaceholder}
          value={draft}
          onChangeText={setDraft}
          placeholder={listening ? t.listening : t.chatPlaceholder}
          placeholderTextColor={C.muted}
          style={s.chatInput}
          multiline
          maxLength={4000}
        />
        <View style={[s.row, { justifyContent: "space-between" }]}>
          <View style={s.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={listening ? t.stopVoice : t.voice}
              onPress={voice}
              style={s.iconButton}
            >
              <Icon
                name="mic"
                size={20}
                color={listening ? C.accent : C.muted}
              />
            </Pressable>
            {last && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.speak}
                style={s.iconButton}
                onPress={async () => {
                  if (await Speech.isSpeakingAsync()) {
                    await Speech.stop();
                  } else
                    Speech.speak(last.text, {
                      language:
                        state.profile.locale === "ru" ? "ru-RU" : "en-US",
                      rate: 0.94,
                    });
                }}
              >
                <Icon name="volume" size={20} color={C.muted} />
              </Pressable>
            )}
          </View>
          <Button
            title={t.send}
            disabled={!draft.trim()}
            loading={busy}
            onPress={send}
            icon={<Icon name="send" size={15} color={C.bg} />}
          />
        </View>
      </View>
      {state.messages.some((m) => m.role === "user") && (
        <Button
          title={t.rememberChat}
          variant="ghost"
          onPress={() =>
            remember(
              state.messages.filter((m) => m.role === "user").at(-1)!.text,
            )
          }
        />
      )}
      <T muted style={s.chatFootnote}>
        {ctx.offline
          ? t.offline
          : ai.ready
            ? ai.ollama ? t.localChatFootnote : t.privateByDesign
            : ai.title}
      </T>
    </View>
  );
}

function Predict(ctx: Context & { reduced: boolean }) {
  const { state, t, busy, mutate, announce, reduced } = ctx;
  const [situation, setSituation] = useState("");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const [feedback, setFeedback] = useState("");
  const [filter, setFilter] = useState(false);
  const prediction = state.predictions.find((p) => p.id === id);
  async function create() {
    const before = new Set(state.predictions.map((p) => p.id));
    const result = await mutate("/predict", "POST", {
      situation: situation.trim(),
      options: [a.trim(), b.trim()],
    });
    if (result) {
      setId(result.predictions.find((p) => !before.has(p.id))?.id || null);
      setChoice("");
      setFeedback("");
    }
  }
  return (
    <View style={s.narrowPage}>
      <PageHead
        kicker={t.predictKicker}
        title={t.predictTitle}
        body={t.predictBody}
      />
      {prediction ? (
        <View style={{ gap: 20 }}>
          <Button title={t.back} variant="ghost" onPress={() => setId(null)} />
          <Card style={s.predictionCard}>
            <View style={{ alignItems: "center" }}>
              <Twin
                size={160}
                state={
                  prediction.outcome
                    ? prediction.outcome.correct
                      ? "HAPPY"
                      : "LEARNING"
                    : prediction.choice
                      ? "CONFIDENT"
                      : "UNCERTAIN"
                }
                reducedMotion={reduced}
              />
              <Kicker>{t.myPrediction}</Kicker>
              <T style={s.predictionChoice}>{prediction.choice || t.abstain}</T>
              {prediction.choice && (
                <Badge accent>
                  {t.confidence} · {pct(prediction.confidence * 100)}
                </Badge>
              )}
            </View>
            <T
              muted
              style={{
                textAlign: "center",
                marginVertical: 20,
                lineHeight: 23,
              }}
            >
              {prediction.situation}
            </T>
            <View style={s.separator} />
            <T style={{ fontSize: 13, fontWeight: "600", marginBottom: 10 }}>
              {t.reason}
            </T>
            <T muted style={{ lineHeight: 23 }}>
              {prediction.reasoning}
            </T>
            <Sources {...ctx} ids={prediction.memoryIds} />
          </Card>
          {prediction.outcome ? (
            <Card>
              <View style={[s.row, { marginBottom: 13 }]}>
                <Icon
                  name={prediction.outcome.correct ? "check" : "leaf"}
                  size={22}
                />
                <T style={{ fontSize: 19, fontWeight: "500", flex: 1 }}>
                  {!prediction.choice
                    ? t.abstainedResult
                    : prediction.outcome.correct
                      ? t.correct
                      : t.incorrect}
                </T>
              </View>
              <T style={{ lineHeight: 24 }}>
                {t.actualChoice}: {prediction.outcome.choice}
              </T>
              {!!prediction.outcome.feedback && (
                <T muted style={{ lineHeight: 24, marginTop: 10 }}>
                  {prediction.outcome.feedback}
                </T>
              )}
              <T muted style={{ fontSize: 13, lineHeight: 22, marginTop: 14 }}>
                {t.outcomeSaved}
              </T>
            </Card>
          ) : (
            <View style={{ gap: 16 }}>
              <SectionTitle title={t.yourChoice} />
              {prediction.options.map((option) => (
                <Pressable
                  key={option}
                  style={[s.option, choice === option && s.optionSelected]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: choice === option }}
                  onPress={() => setChoice(option)}
                >
                  <T style={{ flex: 1 }}>{option}</T>
                  {choice === option && <Icon name="check" size={18} />}
                </Pressable>
              ))}
              <Field
                label={t.feedback}
                value={feedback}
                onChangeText={setFeedback}
                placeholder={t.feedbackPlaceholder}
                multiline
                maxLength={2000}
              />
              <Button
                title={t.submitOutcome}
                loading={busy}
                disabled={!choice}
                onPress={async () => {
                  if (
                    prediction.choice &&
                    choice !== prediction.choice &&
                    !feedback.trim()
                  ) {
                    announce(t.feedbackRequired);
                    return;
                  }
                  await mutate(`/prediction/${prediction.id}/outcome`, "POST", {
                    choice,
                    feedback: feedback.trim(),
                  });
                }}
              />
            </View>
          )}
        </View>
      ) : (
        <>
          <Card style={{ gap: 19 }}>
            <View style={[s.row, { marginBottom: 4 }]}>
              <Icon name="sparkles" size={22} />
              <T muted style={{ fontSize: 12, flex: 1 }}>
                {t.predictBody}
              </T>
            </View>
            <Field
              label={t.situation}
              value={situation}
              onChangeText={setSituation}
              placeholder={t.situationPlaceholder}
              multiline
              maxLength={2000}
            />
            <Field
              label={t.optionA}
              value={a}
              onChangeText={setA}
              placeholder={t.optionAPlaceholder}
              maxLength={200}
            />
            <Field
              label={t.optionB}
              value={b}
              onChangeText={setB}
              placeholder={t.optionBPlaceholder}
              maxLength={200}
            />
            <Button
              title={t.makePrediction}
              loading={busy}
              disabled={
                !state.privacy.predictionsEnabled ||
                !situation.trim() ||
                !a.trim() ||
                !b.trim() ||
                a.trim().toLowerCase() === b.trim().toLowerCase()
              }
              onPress={create}
            />
            {!state.privacy.predictionsEnabled && (
              <T muted>{t.predictionDisabled}</T>
            )}
          </Card>
          <View style={{ marginTop: 36 }}>
            <SectionTitle title={t.predictionHistory} />
            <View style={[s.wrap, { marginBottom: 18 }]}>
              <Chip
                text={t.all}
                active={!filter}
                onPress={() => setFilter(false)}
              />
              <Chip
                text={t.mismatches}
                active={filter}
                onPress={() => setFilter(true)}
              />
            </View>
            {newest(state.predictions)
              .filter(
                (p) => !filter || (p.choice && p.outcome && !p.outcome.correct),
              )
              .map((p) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  style={s.listRow}
                  onPress={() => {
                    setId(p.id);
                    setChoice("");
                    setFeedback("");
                  }}
                >
                  <View style={s.listIcon}>
                    <Icon
                      name={
                        p.outcome
                          ? p.outcome.correct
                            ? "check"
                            : "leaf"
                          : "sparkles"
                      }
                      size={18}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 5 }}>
                    <T style={{ lineHeight: 22 }}>{p.situation}</T>
                    <T muted style={{ fontSize: 12 }}>
                      {p.choice || t.abstain} ·{" "}
                      {new Date(p.createdAt).toLocaleDateString(t.dateLocale)}
                    </T>
                  </View>
                  <Icon name="chevron" size={17} color={C.muted} />
                </Pressable>
              ))}
            {!state.predictions.length && (
              <EmptyState title={t.noPredictions} body={t.noPredictionsBody} />
            )}{" "}
            {!!state.predictions.length &&
              filter &&
              !state.predictions.some(
                (p) => p.choice && p.outcome && !p.outcome.correct,
              ) && <T muted>{t.noMismatch}</T>}
          </View>
        </>
      )}
    </View>
  );
}

function Chip({
  text,
  active,
  onPress,
}: {
  text: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[s.chip, active && s.chipActive]}
      onPress={onPress}
    >
      <T style={{ fontSize: 12, color: active ? C.accent : C.muted }}>{text}</T>
    </Pressable>
  );
}
function Memories(ctx: Context) {
  const { state, t, openMemory, open } = ctx;
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category | null>(null);
  const memories = newest(state.memories).filter(
    (m) =>
      m.active &&
      (!category || m.category === category) &&
      m.text.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <View>
      <PageHead
        kicker={t.memoryKicker}
        title={t.memoryTitle}
        body={t.memoryBody}
      />
      <View style={{ gap: 18 }}>
        <Field
          value={search}
          onChangeText={setSearch}
          placeholder={t.searchMemory}
          accessibilityLabel={t.searchMemory}
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingBottom: 5 }}
        >
          <Chip
            text={t.all}
            active={!category}
            onPress={() => setCategory(null)}
          />
          {categories.map((c) => (
            <Chip
              key={c}
              text={t[c]}
              active={category === c}
              onPress={() => setCategory(c)}
            />
          ))}
        </ScrollView>
        <Button
          title={t.addMemory}
          variant="secondary"
          onPress={() => open("addMemory")}
          icon={<Icon name="plus" size={18} />}
        />
      </View>
      <View style={{ gap: 13, marginTop: 24 }}>
        {memories.map((m) => (
          <Card key={m.id} onPress={() => openMemory(m.id)}>
            <View
              style={[
                s.row,
                { justifyContent: "space-between", marginBottom: 17 },
              ]}
            >
              <Badge accent={m.kind === "fact"}>
                {m.kind === "fact" ? t.fact : t.inference}
              </Badge>
              <T muted style={{ fontSize: 11 }}>
                {t[m.category]}
              </T>
            </View>
            <T style={{ fontSize: 18, lineHeight: 27 }}>{m.text}</T>
            <View style={[s.row, { marginTop: 20 }]}>
              <Icon name="history" size={13} color={C.muted} />
              <T muted style={{ fontSize: 11, flex: 1 }}>
                {new Date(m.updatedAt).toLocaleDateString(t.dateLocale)} ·{" "}
                {pct(m.confidence * 100)}
              </T>
              <Icon name="arrow" size={18} color={C.muted} />
            </View>
          </Card>
        ))}
      </View>
      {!memories.length && (
        <EmptyState
          title={search || category ? t.noResults : t.noMemories}
          body={t.noMemoriesBody}
          action={t.addMemory}
          onAction={() => open("addMemory")}
        />
      )}
    </View>
  );
}

function Mirror(ctx: Context) {
  const { state, t, open } = ctx;
  const ranked = [...categories].sort(
    (a, b) => state.scores.categories[a] - state.scores.categories[b],
  );
  return (
    <View>
      <PageHead
        kicker={t.mirrorKicker}
        title={t.mirrorTitle}
        body={t.mirrorBody}
      />
      <View style={s.mirrorGrid}>
        <Card style={{ flex: 1, minWidth: 260 }}>
          <SectionTitle
            title={t.coverage}
            action="ⓘ"
            onAction={() => open("metric")}
          />
          <View style={{ gap: 22, marginTop: 5 }}>
            {categories.map((c) => (
              <View key={c} style={{ gap: 10 }}>
                <View style={[s.row, { justifyContent: "space-between" }]}>
                  <T style={{ fontSize: 13 }}>{t[c]}</T>
                  <T style={{ fontSize: 12, color: C.muted }}>
                    {pct(state.scores.categories[c])}
                  </T>
                </View>
                <View style={s.progressTrack}>
                  <View
                    style={[
                      s.progressFill,
                      {
                        width: `${state.scores.categories[c]}%`,
                        opacity: state.scores.categories[c] > 30 ? 1 : 0.45,
                      },
                    ]}
                  />
                </View>
              </View>
            ))}
          </View>
        </Card>
        <View style={{ flex: 1, minWidth: 260, gap: 18 }}>
          <Card>
            <Kicker>{t.accuracy}</Kicker>
            <T style={s.accuracyNumber}>
              {state.scores.accuracy === null
                ? "—"
                : pct(state.scores.accuracy)}
            </T>
            <T muted style={{ fontSize: 12 }}>
              {state.scores.predictionCount} {t.resolved}
            </T>
            <T muted style={{ fontSize: 13, lineHeight: 22, marginTop: 18 }}>
              {t.accuracyBody}
            </T>
          </Card>
          <Card>
            <View style={[s.row, { marginBottom: 14 }]}>
              <Icon name="eye" size={21} />
              <T style={{ fontSize: 18, flex: 1 }}>{t.blindSpots}</T>
            </View>
            <T muted style={{ fontSize: 13, lineHeight: 22 }}>
              {t.blindSpotsBody}
            </T>
            <View style={[s.wrap, { marginVertical: 20 }]}>
              {ranked.slice(0, 3).map((c) => (
                <Badge key={c}>{t[c]}</Badge>
              ))}
            </View>
            <Button
              title={t.learnMore}
              variant="secondary"
              onPress={() => open("question")}
            />
          </Card>
        </View>
      </View>
      <View style={{ marginTop: 34 }}>
        <SectionTitle
          title={t.observations}
          action={t.timeline}
          onAction={() => open("timeline")}
        />
        {state.insights.length ? (
          state.insights.map((insight) => (
            <Card key={insight.id} style={{ marginBottom: 14 }}>
              <Badge>
                {insight.kind === "contradiction"
                  ? t.contradictions
                  : insight.kind === "change"
                    ? t.changes
                    : t.observations}
              </Badge>
              <T style={{ fontSize: 20, lineHeight: 29, marginVertical: 16 }}>
                {insight.title}
              </T>
              <T muted style={{ lineHeight: 24 }}>
                {insight.text}
              </T>
              <Sources {...ctx} ids={insight.memoryIds} />
            </Card>
          ))
        ) : (
          <EmptyState title={t.noInsights} body={t.noInsightsBody} />
        )}
      </View>
    </View>
  );
}

function Info({
  title,
  text,
  icon,
}: {
  title: string;
  text: string;
  icon: string;
}) {
  return (
    <View style={{ gap: 22 }}>
      <View style={s.infoIcon}>
        <Icon name={icon} size={26} />
      </View>
      <T accessibilityRole="header" style={s.sheetTitle}>
        {title}
      </T>
      <T muted style={{ fontSize: 15, lineHeight: 26 }}>
        {text}
      </T>
    </View>
  );
}
function MemoryDetail({
  memory,
  onClose,
  ...ctx
}: Context & { memory?: Memory; onClose: () => void }) {
  const { t, busy, mutate } = ctx;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(memory?.text || "");
  if (!memory || !memory.active)
    return <EmptyState title={t.noResults} body={t.forgotten} />;
  return (
    <View style={{ gap: 19 }}>
      <Kicker>{t.memoryDetail}</Kicker>
      <Badge accent={memory.kind === "fact"}>
        {memory.kind === "fact" ? t.fact : t.inference}
      </Badge>
      {editing ? (
        <Field
          label={t.memoryText}
          value={text}
          onChangeText={setText}
          multiline
          maxLength={2000}
        />
      ) : (
        <T style={s.sheetTitle}>{memory.text}</T>
      )}
      <View style={s.separator} />
      <Meta label={t.memorySource} value={memory.source} />
      <Meta label={t.confidence} value={pct(memory.confidence * 100)} />
      <Meta label={t.category} value={t[memory.category]} />
      <Meta
        label={t.created}
        value={new Date(memory.createdAt).toLocaleDateString(t.dateLocale)}
      />
      {memory.versions.some((version) => version.text !== memory.text) && (
        <View style={{ gap: 11 }}>
          <SectionTitle title={t.versions} />
          {memory.versions
            .filter((version) => version.text !== memory.text)
            .map((v, i) => (
              <View key={i} style={s.version}>
                <T style={{ lineHeight: 22 }}>{v.text}</T>
                <T muted style={{ fontSize: 11, marginTop: 7 }}>
                  {new Date(v.at).toLocaleDateString(t.dateLocale)}
                </T>
              </View>
            ))}
        </View>
      )}
      {editing ? (
        <Button
          title={t.save}
          disabled={!text.trim()}
          loading={busy}
          onPress={async () => {
            if (
              await mutate(`/memories/${memory.id}`, "PATCH", {
                text: text.trim(),
              })
            )
              setEditing(false);
          }}
        />
      ) : (
        <Button
          title={t.edit}
          variant="secondary"
          onPress={() => setEditing(true)}
        />
      )}
      <Button
        title={t.reject}
        variant="ghost"
        loading={busy}
        onPress={async () => {
          if (
            await mutate(`/memories/${memory.id}`, "PATCH", { rejected: true })
          )
            onClose();
        }}
      />
      <Button
        title={t.forget}
        variant="danger"
        loading={busy}
        onPress={async () => {
          if (await mutate(`/memories/${memory.id}`, "DELETE")) onClose();
        }}
      />
    </View>
  );
}
function Meta({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ gap: 7 }}>
      <T muted style={{ fontSize: 11 }}>
        {label}
      </T>
      <T style={{ fontSize: 14, lineHeight: 23 }}>{value}</T>
    </View>
  );
}
function MemoryForm({
  initial,
  onClose,
  ...ctx
}: Context & { initial: string; onClose: () => void }) {
  const { t, state, busy, mutate } = ctx;
  const [text, setText] = useState(initial);
  const [category, setCategory] = useState<Category>("values");
  return (
    <View style={{ gap: 22 }}>
      <PageHead kicker={t.memoryKicker} title={t.addMemory} />
      <Field
        label={t.memoryText}
        placeholder={t.memoryPlaceholder}
        value={text}
        onChangeText={setText}
        multiline
        maxLength={2000}
      />
      <T muted style={{ fontSize: 12 }}>
        {t.category}
      </T>
      <View style={s.wrap}>
        {categories.map((c) => (
          <Chip
            key={c}
            text={t[c]}
            active={c === category}
            onPress={() => setCategory(c)}
          />
        ))}
      </View>
      <Button
        title={t.save}
        loading={busy}
        disabled={
          !text.trim() ||
          !state.privacy.memoryEnabled ||
          state.privacy.disabledCategories.includes(category)
        }
        onPress={async () => {
          if (
            await mutate("/memories", "POST", { text: text.trim(), category })
          )
            onClose();
        }}
      />
      {(!state.privacy.memoryEnabled ||
        state.privacy.disabledCategories.includes(category)) && (
        <T muted>{t.memoryDisabled}</T>
      )}
    </View>
  );
}

function Profile(ctx: Context & { logout: () => void }) {
  const { t, state, busy, mutate, open, logout } = ctx;
  const [name, setName] = useState(state.profile.name);
  return (
    <View style={{ gap: 20 }}>
      <PageHead kicker={t.profileKicker} title={t.profileTitle} />
      {state.profile.demo && (
        <Card>
          <Badge accent>{t.demo}</Badge>
          <T muted style={{ marginVertical: 13, lineHeight: 22 }}>
            {t.demoDescription}
          </T>
          <Button title={t.leaveDemo} variant="secondary" onPress={logout} />
        </Card>
      )}
      <Field
        label={t.name}
        value={name}
        onChangeText={setName}
        maxLength={60}
      />
      {name !== state.profile.name && (
        <Button
          title={t.save}
          disabled={!name.trim()}
          loading={busy}
          onPress={() => mutate("/profile", "PATCH", { name: name.trim() })}
        />
      )}
      <View
        style={[s.row, { justifyContent: "space-between", flexWrap: "wrap" }]}
      >
        <T>{t.language}</T>
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Chip
            text="Русский"
            active={state.profile.locale === "ru"}
            onPress={() => mutate("/profile", "PATCH", { locale: "ru" })}
          />
          <Chip
            text="English"
            active={state.profile.locale === "en"}
            onPress={() => mutate("/profile", "PATCH", { locale: "en" })}
          />
        </View>
      </View>
      <View style={s.separator} />
      <Menu title={t.goals} icon="target" onPress={() => open("goals")} />
      <Menu
        title={t.relationships}
        icon="people"
        onPress={() => open("relationships")}
      />
      <Menu title={t.privacy} icon="shield" onPress={() => open("privacy")} />
      <Menu title={t.help} icon="help" onPress={() => open("help")} />
      <Menu
        title={t.connection}
        icon="sparkles"
        onPress={() => open("provider")}
      />
      <Button
        title={t.logout}
        variant="ghost"
        onPress={logout}
        icon={<Icon name="logout" size={16} color={C.muted} />}
      />
    </View>
  );
}
function Menu({
  title,
  icon,
  onPress,
}: {
  title: string;
  icon: string;
  onPress: () => void;
}) {
  return (
    <Pressable style={s.menu} onPress={onPress} accessibilityRole="button">
      <Icon name={icon} size={20} color={C.muted} />
      <T style={{ flex: 1 }}>{title}</T>
      <Icon name="chevron" size={17} color={C.muted} />
    </Pressable>
  );
}
function Toggle({
  title,
  value,
  onChange,
  disabled,
}: {
  title: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={[s.row, { justifyContent: "space-between", minHeight: 48 }]}>
      <T style={{ flex: 1, fontSize: 14, lineHeight: 21 }}>{title}</T>
      <Switch
        accessibilityLabel={title}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ false: C.border, true: "#779165" }}
        thumbColor={value ? C.accent : "#C2CBC4"}
      />
    </View>
  );
}
function Privacy(
  ctx: Context & {
    offlineEnabled: boolean;
    setOffline: (value: boolean) => Promise<void>;
  },
) {
  const { t, state, busy, mutate, open, announce, offlineEnabled, setOffline } =
    ctx;
  const [exporting, setExporting] = useState(false);
  async function exportData() {
    const generation = getSessionGeneration();
    setExporting(true);
    try {
      const data = await request<unknown>("/export");
      if (generation !== getSessionGeneration()) return;
      const text = JSON.stringify(data, null, 2);
      if (Platform.OS === "web") {
        const blob = new Blob([text], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `twin-export-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else {
        if (!(await Sharing.isAvailableAsync()))
          throw new Error("Sharing unavailable");
        const file = new File(Paths.cache, `twin-export-${Date.now()}.json`);
        try {
          file.write(text);
          await Sharing.shareAsync(file.uri, {
            mimeType: "application/json",
            UTI: "public.json",
            dialogTitle: t.exportData,
          });
        } finally {
          if (file.exists) file.delete();
        }
      }
      announce(t.exportReady);
    } catch {
      announce(t.errorBody);
    } finally {
      setExporting(false);
    }
  }
  return (
    <View style={{ gap: 18 }}>
      <Info title={t.privacyTitle} text={t.privacyBody} icon="shield" />
      <View style={s.separator} />
      <Toggle
        title={t.memoryEnabled}
        value={state.privacy.memoryEnabled}
        disabled={busy}
        onChange={(value) =>
          mutate("/privacy", "PATCH", { memoryEnabled: value })
        }
      />
      <Toggle
        title={t.predictionEnabled}
        value={state.privacy.predictionsEnabled}
        disabled={busy}
        onChange={(value) =>
          mutate("/privacy", "PATCH", { predictionsEnabled: value })
        }
      />
      <SectionTitle title={t.memoryCategories} />
      <T muted style={{ fontSize: 12, lineHeight: 21 }}>
        {t.excludedHint}
      </T>
      <View style={s.wrap}>
        {categories.map((c) => (
          <Chip
            text={t[c]}
            key={c}
            active={!state.privacy.disabledCategories.includes(c)}
            onPress={() =>
              mutate("/privacy", "PATCH", {
                disabledCategories: state.privacy.disabledCategories.includes(c)
                  ? state.privacy.disabledCategories.filter((x) => x !== c)
                  : [...state.privacy.disabledCategories, c],
              })
            }
          />
        ))}
      </View>
      <View style={s.separator} />
      <Toggle
        title={t.reducedMotion}
        value={state.privacy.reducedMotion}
        disabled={busy}
        onChange={(value) =>
          mutate("/privacy", "PATCH", { reducedMotion: value })
        }
      />
      {Platform.OS !== "web" && (
        <Toggle
          title={t.haptics}
          value={state.privacy.haptics}
          disabled={busy}
          onChange={(value) => mutate("/privacy", "PATCH", { haptics: value })}
        />
      )}
      <Toggle
        title={t.offlineCache}
        value={offlineEnabled}
        onChange={(value) =>
          setOffline(value).catch(() => announce(t.errorBody))
        }
      />
      <T muted style={{ fontSize: 12, lineHeight: 21 }}>
        {t.offlineCacheHint}
      </T>
      <View style={s.separator} />
      <Button
        title={t.exportData}
        variant="secondary"
        loading={exporting}
        onPress={exportData}
        icon={<Icon name="download" size={18} />}
      />
      <Button
        title={t.clearChat}
        variant="ghost"
        onPress={() => open("clearChat")}
      />
      <Button
        title={t.deleteAccount}
        variant="danger"
        onPress={() => open("deleteAccount")}
      />
    </View>
  );
}

function Goals(ctx: Context) {
  const { t, state, busy, mutate } = ctx;
  const [text, setText] = useState("");
  return (
    <View style={{ gap: 20 }}>
      <PageHead kicker={t.goals} title={t.goalsTitle} />
      <Field
        value={text}
        onChangeText={setText}
        placeholder={t.goalPlaceholder}
        accessibilityLabel={t.goalPlaceholder}
        maxLength={1000}
      />
      <Button
        title={t.addGoal}
        loading={busy}
        disabled={!text.trim()}
        onPress={async () => {
          const submitted = text;
          if (await mutate("/goals", "POST", { text: submitted.trim() }))
            setText((current) => (current === submitted ? "" : current));
        }}
      />
      {state.goals.map((goal) => (
        <Card key={goal.id}>
          <View style={s.row}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: goal.done }}
              accessibilityLabel={goal.done ? t.reopenGoal : t.completeGoal}
              onPress={() =>
                mutate(`/goals/${goal.id}`, "PATCH", { done: !goal.done })
              }
              style={s.iconButton}
            >
              <View
                style={[s.checkbox, goal.done && { backgroundColor: C.accent }]}
              >
                {goal.done && <Icon name="check" size={14} color={C.bg} />}
              </View>
            </Pressable>
            <T
              style={{
                flex: 1,
                lineHeight: 23,
                color: goal.done ? C.muted : C.text,
                textDecorationLine: goal.done ? "line-through" : "none",
              }}
            >
              {goal.text}
            </T>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.delete}
              style={s.iconButton}
              onPress={() => mutate(`/goals/${goal.id}`, "DELETE")}
            >
              <Icon name="trash" size={16} color={C.muted} />
            </Pressable>
          </View>
        </Card>
      ))}
      {!state.goals.length && (
        <EmptyState title={t.noGoals} body={t.noGoalsBody} />
      )}
    </View>
  );
}
function People(ctx: Context) {
  const { t, state, busy, mutate } = ctx;
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  return (
    <View style={{ gap: 20 }}>
      <PageHead kicker={t.relationships} title={t.relationshipsTitle} />
      <Field
        label={t.personName}
        value={name}
        onChangeText={setName}
        maxLength={100}
      />
      <Field
        label={t.personContext}
        value={context}
        onChangeText={setContext}
        maxLength={1000}
        multiline
      />
      <Button
        title={t.addPerson}
        disabled={!name.trim() || !context.trim()}
        loading={busy}
        onPress={async () => {
          if (
            await mutate("/relationships", "POST", {
              name: name.trim(),
              context: context.trim(),
            })
          ) {
            setName((current) => (current === name ? "" : current));
            setContext((current) => (current === context ? "" : current));
          }
        }}
      />
      {state.relationships.map((person) => (
        <Card key={person.id}>
          <View style={s.row}>
            <View style={{ flex: 1, gap: 9 }}>
              <T style={{ fontSize: 19 }}>{person.name}</T>
              <T muted style={{ lineHeight: 23 }}>
                {person.context}
              </T>
            </View>
            <Pressable
              style={s.iconButton}
              accessibilityRole="button"
              accessibilityLabel={t.delete}
              onPress={() => mutate(`/relationships/${person.id}`, "DELETE")}
            >
              <Icon name="trash" size={17} color={C.muted} />
            </Pressable>
          </View>
        </Card>
      ))}
      {!state.relationships.length && (
        <EmptyState title={t.noPeople} body={t.noPeopleBody} />
      )}
    </View>
  );
}
function Timeline(ctx: Context) {
  const { state, t, openMemory } = ctx;
  const events = [
    ...state.memories
      .filter((m) => m.active)
      .map((m) => ({
        id: m.id,
        text: m.text,
        date: m.updatedAt,
        kind: "memory",
      })),
    ...state.predictions
      .filter((p) => p.outcome)
      .map((p) => ({
        id: p.id,
        text: `${p.situation} → ${p.outcome!.choice}`,
        date: p.outcome!.at,
        kind: "prediction",
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <View style={{ gap: 22 }}>
      <PageHead kicker={t.mirror} title={t.timeline} />
      {events.map((event) => (
        <Pressable
          key={event.id}
          style={s.timelineRow}
          disabled={event.kind !== "memory"}
          onPress={() => openMemory(event.id)}
          accessibilityRole={event.kind === "memory" ? "button" : undefined}
        >
          <View style={s.timelineDot} />
          <View style={{ flex: 1, gap: 9 }}>
            <T muted style={{ fontSize: 11 }}>
              {new Date(event.date).toLocaleDateString(t.dateLocale, {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}{" "}
              · {event.kind === "memory" ? t.memoryEvent : t.predictionEvent}
            </T>
            <T style={{ lineHeight: 25 }}>{event.text}</T>
          </View>
        </Pressable>
      ))}
      {!events.length && (
        <EmptyState title={t.noHistory} body={t.noMemoriesBody} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  loading: { flex: 1, justifyContent: "center", alignItems: "center", gap: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  authScroll: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingVertical: 28,
    maxWidth: 1400,
    width: "100%",
    alignSelf: "center",
  },
  authTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  welcome: {
    flex: 1,
    justifyContent: "center",
    paddingTop: 48,
    paddingBottom: 30,
  },
  welcomeWide: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 70,
    minHeight: 720,
  },
  welcomeWords: { flex: 1, zIndex: 1 },
  welcomeTitle: {
    fontSize: 72,
    lineHeight: 82,
    letterSpacing: -3,
    fontWeight: "300",
    marginTop: 22,
  },
  welcomeBody: { fontSize: 17, lineHeight: 29, maxWidth: 390, marginTop: 24 },
  welcomeArt: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 330,
  },
  artCaption: {
    fontSize: 11,
    color: C.muted,
    letterSpacing: 3,
    marginTop: -12,
  },
  authForm: {
    width: "100%",
    maxWidth: 440,
    alignSelf: "center",
    paddingVertical: 56,
    gap: 20,
  },
  onboarding: { flexGrow: 1, padding: 25, alignItems: "center" },
  onboardingTop: {
    width: "100%",
    maxWidth: 1000,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  questionOnboard: { width: "100%", maxWidth: 520, paddingVertical: 55 },
  reveal: {
    maxWidth: 500,
    width: "100%",
    alignItems: "center",
    paddingVertical: 25,
  },
  revealTitle: {
    fontSize: 35,
    lineHeight: 44,
    letterSpacing: -1,
    textAlign: "center",
    marginTop: 6,
  },
  app: { flex: 1, flexDirection: "row" },
  sidebar: {
    width: 108,
    borderRightWidth: 1,
    borderRightColor: C.border,
    alignItems: "center",
    paddingVertical: 30,
    justifyContent: "space-between",
  },
  sidebarMark: { width: 50, height: 64, alignItems: "center" },
  sidebarProfile: {
    width: 44,
    height: 44,
    borderRadius: 15,
    backgroundColor: C.accent,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 3,
  },
  main: { flex: 1 },
  topbar: {
    height: 84,
    paddingHorizontal: 24,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  brandGlyph: {
    width: 25,
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  brandLine: {
    width: 10,
    height: 22,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: C.accent,
    transform: [{ rotate: "26deg" }],
  },
  brandText: { fontSize: 17, letterSpacing: 4, fontWeight: "600" },
  status: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 12,
  },
  statusDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: C.accent,
  },
  iconButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  page: {
    padding: 24,
    paddingBottom: 36,
    flexGrow: 1,
    width: "100%",
    maxWidth: 1320,
    alignSelf: "center",
  },
  pageWide: { paddingHorizontal: 44, paddingVertical: 35 },
  pageHead: { gap: 15, marginBottom: 30 },
  kicker: {
    fontSize: 10,
    letterSpacing: 2.6,
    color: C.muted,
    fontWeight: "500",
  },
  pageTitle: {
    fontSize: 34,
    lineHeight: 43,
    fontWeight: "400",
    letterSpacing: -1.2,
  },
  subtitle: { fontSize: 14, lineHeight: 24, maxWidth: 550 },
  narrowPage: { maxWidth: 760, width: "100%", alignSelf: "center" },
  homeIntro: { gap: 12, marginBottom: 29 },
  greeting: { fontSize: 27, fontWeight: "400", letterSpacing: -0.8 },
  homeColumns: { gap: 28 },
  hero: {
    backgroundColor: "#0E1310",
    borderRadius: 26,
    borderWidth: 1,
    borderColor: "#26332A",
    overflow: "hidden",
    minWidth: 0,
  },
  heroTop: {
    paddingHorizontal: 24,
    paddingTop: 22,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  tinyMono: { fontSize: 10, letterSpacing: 2 },
  twinStage: {
    height: 310,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  stageHalo: {
    position: "absolute",
    height: 210,
    width: 210,
    borderRadius: 200,
    backgroundColor: "#CAEDAB",
    opacity: 0.012,
  },
  heroBottom: { padding: 26, paddingTop: 0 },
  heroQuote: {
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -1.1,
    fontWeight: "300",
    textAlign: "center",
    marginBottom: 25,
  },
  understanding: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    marginBottom: 27,
    paddingHorizontal: 6,
  },
  percent: {
    fontSize: 45,
    lineHeight: 52,
    letterSpacing: -2,
    fontWeight: "300",
  },
  percentSign: { fontSize: 21, letterSpacing: 0, color: C.muted },
  progressTrack: {
    height: 3,
    borderRadius: 3,
    backgroundColor: "#27302A",
    overflow: "hidden",
  },
  progressFill: { height: "100%", backgroundColor: C.accent, borderRadius: 3 },
  homeAside: { gap: 19, minWidth: 0 },
  dailyCard: { padding: 25, overflow: "hidden" },
  dailyIcon: {
    width: 44,
    height: 44,
    borderRadius: 15,
    backgroundColor: "#202B21",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
  },
  dailyTitle: {
    fontSize: 23,
    lineHeight: 30,
    letterSpacing: -0.5,
    marginBottom: 12,
  },
  dailyDecoration: {
    position: "absolute",
    width: 110,
    height: 110,
    borderRadius: 60,
    borderWidth: 1,
    borderColor: "#35432E",
    right: -48,
    top: -44,
    opacity: 0.55,
  },
  predictShortcut: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 21,
    padding: 19,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
  },
  shortcutIcon: {
    height: 43,
    width: 43,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 15,
  },
  latest: { paddingTop: 12 },
  timelineRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 16,
    paddingVertical: 15,
  },
  timelineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: C.accent,
    marginTop: 8,
  },
  footerLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 27,
    paddingVertical: 5,
  },
  bottomNav: {
    flexDirection: "row",
    justifyContent: "space-around",
    backgroundColor: C.bg,
    borderTopWidth: 1,
    borderTopColor: C.border,
    paddingTop: 6,
    paddingBottom: 6,
  },
  navItem: {
    minHeight: 62,
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    maxWidth: 98,
    borderRadius: 16,
  },
  navActive: { backgroundColor: "#141D16" },
  navDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: C.accent,
    position: "absolute",
    bottom: 4,
  },
  offlineBanner: {
    padding: 10,
    alignItems: "center",
    backgroundColor: "#1B251A",
  },
  modalWrap: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.76)",
  },
  sheet: {
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 28,
    maxHeight: "92%",
    maxWidth: 580,
    width: "100%",
    paddingTop: 30,
    overflow: "hidden",
  },
  sheetHandle: {
    position: "absolute",
    top: 12,
    width: 34,
    height: 3,
    borderRadius: 2,
    backgroundColor: C.border,
    alignSelf: "center",
  },
  sheetClose: {
    position: "absolute",
    top: 15,
    right: 15,
    zIndex: 5,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetContent: { padding: 28, paddingTop: 35, paddingBottom: 36 },
  sheetTitle: { fontSize: 29, lineHeight: 39, letterSpacing: -0.6 },
  infoIcon: {
    height: 58,
    width: 58,
    borderRadius: 20,
    backgroundColor: "#222F23",
    alignItems: "center",
    justifyContent: "center",
  },
  questionTitle: { fontSize: 27, lineHeight: 37, letterSpacing: -0.4 },
  option: {
    minHeight: 64,
    padding: 17,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 17,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: C.bg,
  },
  optionSelected: { borderColor: C.accent, backgroundColor: "#1A241B" },
  optionLetter: {
    height: 28,
    width: 28,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: "center",
    justifyContent: "center",
  },
  chatConnection: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginBottom: 22,
    gap: 8,
  },
  chatEmpty: { alignItems: "center", paddingBottom: 32 },
  prompt: {
    padding: 17,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 17,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  messages: { gap: 22, paddingBottom: 28 },
  message: { maxWidth: "94%", padding: 22, borderRadius: 22 },
  userMessage: {
    alignSelf: "flex-end",
    backgroundColor: "#263226",
    borderBottomRightRadius: 6,
  },
  assistantMessage: {
    alignSelf: "flex-start",
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderBottomLeftRadius: 6,
  },
  sourceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 9,
    minHeight: 44,
  },
  composer: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: "#3B483C",
    borderRadius: 22,
    padding: 13,
  },
  chatInput: {
    color: C.text,
    fontSize: 15,
    lineHeight: 23,
    minHeight: 65,
    maxHeight: 180,
    padding: 8,
    paddingTop: 10,
    textAlignVertical: "top",
  },
  chatFootnote: {
    textAlign: "center",
    fontSize: 11,
    marginTop: 16,
    lineHeight: 20,
  },
  predictionCard: { padding: 26 },
  predictionChoice: {
    fontSize: 30,
    lineHeight: 39,
    textAlign: "center",
    marginVertical: 16,
    letterSpacing: -0.7,
  },
  separator: { height: 1, backgroundColor: C.border, marginVertical: 5 },
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 30,
    minHeight: 44,
    justifyContent: "center",
  },
  chipActive: { borderColor: "#617A51", backgroundColor: "#1D2A1D" },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    paddingVertical: 19,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  listIcon: {
    height: 42,
    width: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    backgroundColor: C.surface,
  },
  mirrorGrid: { flexDirection: "row", flexWrap: "wrap", gap: 18 },
  accuracyNumber: {
    fontSize: 64,
    lineHeight: 77,
    letterSpacing: -3,
    fontWeight: "300",
    marginVertical: 13,
  },
  version: {
    padding: 15,
    borderLeftWidth: 1,
    borderColor: "#647558",
    backgroundColor: C.bg,
  },
  menu: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 54 },
  checkbox: {
    height: 23,
    width: 23,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: C.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  toast: {
    position: "absolute",
    bottom: 92,
    alignSelf: "center",
    maxWidth: 560,
    width: "92%",
    padding: 18,
    borderWidth: 1,
    borderColor: "#506247",
    backgroundColor: "#1D291F",
    borderRadius: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    zIndex: 100,
    elevation: 20,
  },
});
