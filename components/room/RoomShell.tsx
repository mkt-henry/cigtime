"use client";

import { ArrowLeft, ImagePlus, Info, RotateCcw, Send, SmilePlus, Trash2 } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, MouseEvent } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { Button } from "@/components/common/Button";
import {
  REACTIONS,
  REACTION_EMOJI,
  RITUAL_OBJECTS,
  SESSION_DURATION_OPTIONS,
  SESSION_DURATION_SEC,
  roomText,
  type ReportReason,
} from "@/lib/constants";
import { Picker } from "./Picker";
import { ShareCard } from "./ShareCard";
import { InviteFriends } from "./InviteFriends";
import { scrubMessage, validateMessage } from "@/lib/filters";
import { t, type Lang } from "@/lib/i18n";
import { createNickname } from "@/lib/nickname";
import { getAmbientMessages } from "@/lib/randomMessages";
import {
  clearRoomBackground,
  getRoomBackground,
  getSessionDuration,
  saveRoomBackground,
  saveSessionDuration,
} from "@/lib/storage";
import { pickAd, type Ad, type AdPlacement } from "@/lib/ads";
import {
  AMBIENT_VISIBLE_MS,
  MESSAGE_VISIBLE_MS,
  advanceBubbles,
  fadeOut,
  firstAmbientAt,
  nextAmbientAt,
  pickAmbientBody,
} from "@/lib/bubbles";
import { trackEvent } from "@/lib/analytics";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import type { ReactionType, Room, SharedMessage } from "@/lib/types";
import { useAnonymousUser } from "@/hooks/useAnonymousUser";
import { useDaytime } from "@/hooks/useDaytime";
import { useLang } from "@/hooks/useLang";
import { useMutedUsers } from "@/hooks/useMutedUsers";
import { useSessionTimer } from "@/hooks/useSessionTimer";
import { AdBreak } from "./AdBreak";
import { AmbientCanvas } from "./AmbientCanvas";
import { MessageMenu } from "./MessageMenu";
import { RitualObject } from "./RitualObject";
import { RoomGuide } from "./RoomGuide";

const AMBIENT_PREFIX = "ambient_";
// Recent thoughts already in the room when you walk in, replayed one at a time.
const BACKLOG_SIZE = 5;

const riseIn = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: "easeOut" as const } },
};

// Stable 0..1 value per message so bubbles bob out of phase with each other.
function seedOf(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return (hash % 1000) / 1000;
}

type FloatingMsg = {
  message: SharedMessage;
  phase: "visible" | "disappearing";
  hideAt: number;
  target: MessageTarget;
};

type MessageTarget = {
  x: number;
  y: number;
};

export function RoomShell({ room }: { room: Room }) {
  const anonymousUser = useAnonymousUser();
  const [durationSec, setDurationSec] = useState(SESSION_DURATION_SEC);
  const timer = useSessionTimer(durationSec);
  const lang = useLang();
  const day = useDaytime();
  const copy = t(lang);
  const { mutedUsers, mute } = useMutedUsers();
  const [objectKey, setObjectKey] = useState(RITUAL_OBJECTS[0].key);
  const [droppedCount, setDroppedCount] = useState(0);
  const [lastThought, setLastThought] = useState<string | null>(null);
  const [adBreak, setAdBreak] = useState<{ ad: Ad; placement: AdPlacement } | null>(null);
  const router = useRouter();
  const [roomBackground, setRoomBackground] = useState<string | null>(null);
  const [floatingMessages, setFloatingMessages] = useState<FloatingMsg[]>([]);
  const [messageTarget, setMessageTarget] = useState<MessageTarget | null>(null);
  const [inputBody, setInputBody] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionRun, setSessionRun] = useState(0);
  const [todayCigaretteCount, setTodayCigaretteCount] = useState(0);
  const [sessionReactionCount, setSessionReactionCount] = useState<number | null>(null);
  const [onlineCount, setOnlineCount] = useState(1);
  const [connectionStatus, setConnectionStatus] = useState<"connecting" | "live" | "unavailable">("connecting");
  const [isSending, setIsSending] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const backgroundInputRef = useRef<HTMLInputElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const completedSessionRef = useRef<string | null>(null);
  const realtimeChannelRef = useRef<RealtimeChannel | null>(null);
  // Real thoughts already shown or queued, so a refetch never brings one back.
  const seenMessageIdsRef = useRef(new Set<string>());
  // Thoughts that were in the room before you arrived, waiting for their turn.
  const backlogRef = useRef<SharedMessage[]>([]);
  const syncedOnceRef = useRef(false);
  const lastAmbientRef = useRef<string | null>(null);
  const nextAmbientAtRef = useRef(0);
  const mutedUsersRef = useRef(mutedUsers);
  mutedUsersRef.current = mutedUsers;

  const selectedObject = RITUAL_OBJECTS.find((object) => object.key === objectKey) ?? RITUAL_OBJECTS[0];

  const addMessage = useCallback((message: SharedMessage) => {
    if (seenMessageIdsRef.current.has(message.id)) return;
    seenMessageIdsRef.current.add(message.id);
    setFloatingMessages((current) => showMessage(current, message, getRandomMessageTarget()));
  }, []);

  const syncMessages = useCallback(async () => {
    const response = await fetch(`/api/messages?roomSlug=${encodeURIComponent(room.slug)}`, {
      cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Messages are unavailable.");

    const latest = (data.messages ?? []) as SharedMessage[];
    const fresh = latest.filter((message) => !seenMessageIdsRef.current.has(message.id));
    for (const message of fresh) seenMessageIdsRef.current.add(message.id);
    const firstSync = !syncedOnceRef.current;
    syncedOnceRef.current = true;
    // On arrival, older thoughts wait in line; anything new after that shows right away.
    if (firstSync) backlogRef.current = fresh.slice(-BACKLOG_SIZE);

    const byId = new Map(latest.map((message) => [message.id, message]));
    setFloatingMessages((current) => {
      let next = current.map((item) => {
        const message = byId.get(item.message.id);
        return message ? { ...item, message } : item;
      });
      if (!firstSync) {
        for (const message of fresh) next = showMessage(next, message, getRandomMessageTarget());
      }
      return next;
    });
    return data.roomId as string | undefined;
  }, [room.slug]);

  useEffect(() => {
    setRoomBackground(getRoomBackground(room.slug));
  }, [room.slug]);

  useEffect(() => {
    seenMessageIdsRef.current = new Set();
    backlogRef.current = [];
    syncedOnceRef.current = false;
  }, [room.slug]);

  // One thought at a time while the room is quiet: replay what was already here,
  // then random ambient lines at random intervals. Every bubble fades out after a few seconds.
  useEffect(() => {
    if (!anonymousUser) return;
    const pool = getAmbientMessages(lang);
    nextAmbientAtRef.current = firstAmbientAt(Date.now());

    const id = window.setInterval(() => {
      const now = Date.now();
      setFloatingMessages((current) => {
        // Drop queued thoughts that are already on screen or from muted people.
        backlogRef.current = backlogRef.current.filter(
          (message) =>
            !current.some((item) => item.message.id === message.id) &&
            !mutedUsersRef.current.includes(message.anonymousUserId),
        );
        const backlog = backlogRef.current;

        let next = advanceBubbles(current, now);
        if (backlog.length && next.some((item) => item.phase === "visible" && isAmbientMessage(item))) {
          next = next.map((item) => (isAmbientMessage(item) ? fadeOut(item, now) : item));
        }
        if (next.length) return next;

        if (backlog.length) return showMessage(next, backlog[0], getRandomMessageTarget(), now);

        if (now < nextAmbientAtRef.current) return next;

        const body = pickAmbientBody(pool, lastAmbientRef.current);
        const ambient = createAmbientMessage(room.slug, body, now);
        lastAmbientRef.current = body;
        nextAmbientAtRef.current = nextAmbientAt(ambient.hideAt);
        return [ambient];
      });
    }, 500);

    return () => window.clearInterval(id);
  }, [anonymousUser, lang, room.slug]);

  useEffect(() => {
    const saved = getSessionDuration();
    if (saved && SESSION_DURATION_OPTIONS.includes(saved)) setDurationSec(saved);
  }, []);

  useEffect(() => {
    if (!anonymousUser) return;
    void trackEvent({
      anonymousUserId: anonymousUser.id,
      eventName: "room_entered",
      roomSlug: room.slug,
    });
  }, [anonymousUser, room.slug]);

  useEffect(() => {
    if (!anonymousUser) return;

    const user = anonymousUser;
    const supabase = createBrowserSupabaseClient();
    let disposed = false;
    let channel: RealtimeChannel | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;

    async function connect() {
      try {
        const roomId = await syncMessages();
        if (disposed) return;

        if (!supabase || typeof roomId !== "string") {
          setConnectionStatus("unavailable");
          return;
        }

        channel = supabase
          .channel(`room:${room.slug}`, { config: { presence: { key: user.id } } })
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              filter: `room_id=eq.${roomId}`,
              schema: "public",
              table: "messages",
            },
            (payload) => {
              const row = payload.new as Record<string, string | null>;
              addMessage({
                id: String(row.id),
                roomSlug: room.slug,
                sessionId: row.session_id,
                anonymousUserId: String(row.anonymous_user_id),
                nickname: String(row.nickname),
                body: String(row.body),
                createdAt: String(row.created_at),
                reactions: [],
              });
            },
          )
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "reactions" },
            (payload) => {
              const row = payload.new as Record<string, string>;
              if (!row.message_id || !REACTIONS.includes(row.reaction_type as ReactionType)) return;
              setFloatingMessages((current) =>
                current.map((item) => {
                  if (item.message.id !== row.message_id) return item;
                  const reactions = item.message.reactions.filter(
                    (reaction) => reaction.anonymous_user_id !== row.anonymous_user_id,
                  );
                  reactions.push({
                    anonymous_user_id: row.anonymous_user_id,
                    reaction_type: row.reaction_type as ReactionType,
                  });
                  return { ...item, message: { ...item.message, reactions } };
                }),
              );
            },
          )
          .on("broadcast", { event: "refresh" }, () => {
            // Every client receives every refresh; coalesce bursts into one fetch.
            clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => void syncMessages(), 1200);
          })
          .on("presence", { event: "sync" }, () => {
            if (!channel) return;
            setOnlineCount(Math.max(1, Object.keys(channel.presenceState()).length));
          })
          .subscribe(async (status) => {
            if (status === "SUBSCRIBED" && channel) {
              setConnectionStatus("live");
              await channel.track({ joinedAt: new Date().toISOString() });
            } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
              setConnectionStatus("unavailable");
            }
          });
        realtimeChannelRef.current = channel;
      } catch {
        if (disposed) return;
        setConnectionStatus("unavailable");
      }
    }

    void connect();

    return () => {
      disposed = true;
      clearTimeout(refreshTimer);
      realtimeChannelRef.current = null;
      if (channel && supabase) void supabase.removeChannel(channel);
    };
  }, [addMessage, anonymousUser, room.slug, syncMessages]);

  useEffect(() => {
    let cancelled = false;

    async function loadTodayCount() {
      try {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json();
        if (!cancelled && typeof data.todayCigaretteCount === "number") {
          setTodayCigaretteCount(data.todayCigaretteCount);
        }
      } catch {
        // Keep the scene usable without the shared counter.
      }
    }

    void loadTodayCount();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!anonymousUser) return;

    const user = anonymousUser;
    let cancelled = false;
    completedSessionRef.current = null;
    setActiveSessionId(null);

    async function createSession() {
      try {
        const response = await fetch("/api/sessions", {
          body: JSON.stringify({
            anonymousUserId: user.id,
            durationSec,
            nickname: user.nickname,
            objectKey,
            roomSlug: room.slug,
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        });

        if (!response.ok) return;
        const data = await response.json();

        if (!cancelled && typeof data.id === "string") {
          setActiveSessionId(data.id);
        }
      } catch {
        // Local interaction still works when the DB is unavailable.
      }
    }

    void createSession();

    return () => {
      cancelled = true;
    };
  }, [anonymousUser, durationSec, objectKey, room.slug, sessionRun]);

  useEffect(() => {
    if (!anonymousUser || !timer.isDone || !activeSessionId || completedSessionRef.current === activeSessionId) return;

    const anonymousUserId = anonymousUser.id;
    completedSessionRef.current = activeSessionId;

    async function completeSession() {
      try {
        const response = await fetch("/api/sessions", {
          body: JSON.stringify({
            anonymousUserId,
            id: activeSessionId,
            status: "completed",
          }),
          headers: { "Content-Type": "application/json" },
          method: "PATCH",
        });

        if (!response.ok) return;
        const data = await response.json();

        if (typeof data.todayCigaretteCount === "number") {
          setTodayCigaretteCount(data.todayCigaretteCount);
        }
        if (typeof data.sessionReactionCount === "number") {
          setSessionReactionCount(data.sessionReactionCount);
        }
      } catch {
        // Shared ashtray is best-effort.
      }
    }

    void completeSession();
  }, [activeSessionId, anonymousUser, timer.isDone]);

  // The input stays open; tapping the scene only picks where the next thought lands.
  // Only mouse users get focus moved to the input, so a tap on a phone doesn't pop the keyboard.
  function pickTarget(target: MessageTarget) {
    setMessageTarget(target);
    if (window.matchMedia("(pointer: fine)").matches) chatInputRef.current?.focus();
  }

  function handleSceneClick(event: MouseEvent<HTMLElement>) {
    if (room.isSilent) return;
    pickTarget(getMessageTarget(event.clientX, event.clientY));
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!anonymousUser) return;

    const validationError = validateMessage(inputBody, lang);
    if (validationError) {
      setInputError(validationError);
      return;
    }

    if (!activeSessionId) {
      setInputError(copy.errorConnecting);
      return;
    }

    const scrubbedBody = scrubMessage(inputBody);
    setIsSending(true);
    setInputError(null);

    try {
      const response = await fetch("/api/messages", {
        body: JSON.stringify({
          anonymousUserId: anonymousUser.id,
          body: scrubbedBody,
          lang,
          nickname: anonymousUser.nickname,
          roomSlug: room.slug,
          sessionId: activeSessionId,
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? copy.errorSend);

      const message = { ...data, reactions: [] } as SharedMessage;
      seenMessageIdsRef.current.add(message.id);
      const target = messageTarget ?? getDefaultMessageTarget();
      setFloatingMessages((current) =>
        showMessage(
          current.filter((item) => item.message.id !== message.id),
          message,
          target,
        ),
      );
      setDroppedCount((value) => value + 1);
      setLastThought(scrubbedBody);
      void realtimeChannelRef.current?.send({
        type: "broadcast",
        event: "refresh",
        payload: { messageId: message.id },
      });
      setInputBody("");
      setMessageTarget(null);
    } catch (error) {
      setInputError(error instanceof Error ? error.message : copy.errorSend);
    } finally {
      setIsSending(false);
    }
  }

  async function react(messageId: string, reactionType: ReactionType) {
    if (!anonymousUser) return;

    const applyReaction = (current: FloatingMsg[]) =>
      current.map((item) => {
        if (item.message.id !== messageId) return item;
        const reactions = item.message.reactions.filter(
          (reaction) => reaction.anonymous_user_id !== anonymousUser.id,
        );
        reactions.push({ anonymous_user_id: anonymousUser.id, reaction_type: reactionType });
        return { ...item, message: { ...item.message, reactions } };
      });

    setFloatingMessages(applyReaction);

    const response = await fetch("/api/reactions", {
      body: JSON.stringify({ anonymousUserId: anonymousUser.id, messageId, reactionType }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      setInputError(data?.error ?? copy.errorReaction);
    } else {
      void realtimeChannelRef.current?.send({
        type: "broadcast",
        event: "refresh",
        payload: { messageId },
      });
    }
  }

  async function report(messageId: string, reason: ReportReason) {
    if (!anonymousUser) return;
    const response = await fetch("/api/reports", {
      body: JSON.stringify({
        messageId,
        reason,
        reporterAnonymousUserId: anonymousUser.id,
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });

    if (response.ok) {
      setFloatingMessages((current) => current.filter((item) => item.message.id !== messageId));
      return;
    }

    const data = await response.json().catch(() => null);
    setInputError(data?.error ?? copy.errorReport);
  }

  function trackShare() {
    if (!anonymousUser) return;
    void trackEvent({
      anonymousUserId: anonymousUser.id,
      eventName: "share_clicked",
      roomSlug: room.slug,
      sessionId: activeSessionId,
    });
  }

  function startAdBreak(placement: AdPlacement) {
    const ad = pickAd();
    setAdBreak({ ad, placement });
    if (anonymousUser) {
      void trackEvent({
        anonymousUserId: anonymousUser.id,
        eventName: "ad_viewed",
        metadata: { adId: ad.id, placement },
        roomSlug: room.slug,
        sessionId: activeSessionId,
      });
    }
  }

  function trackAdClick(ad: Ad, placement: AdPlacement) {
    if (!anonymousUser) return;
    void trackEvent({
      anonymousUserId: anonymousUser.id,
      eventName: "ad_clicked",
      metadata: { adId: ad.id, placement },
      roomSlug: room.slug,
      sessionId: activeSessionId,
    });
  }

  function finishAdBreak() {
    const placement = adBreak?.placement;
    setAdBreak(null);
    if (placement === "take_another") restart();
    if (placement === "leave_lighter") router.push("/");
  }

  function restart() {
    timer.restart();
    setDroppedCount(0);
    setLastThought(null);
    setSessionReactionCount(null);
    setFloatingMessages([]);
    setSessionRun((value) => value + 1);
    if (anonymousUser) {
      void trackEvent({
        anonymousUserId: anonymousUser.id,
        eventName: "session_restarted",
        roomSlug: room.slug,
      });
    }
  }

  // A new length starts a fresh cigtime, the same way switching objects does.
  function changeDuration(seconds: number) {
    saveSessionDuration(seconds);
    setDurationSec(seconds);
    setDroppedCount(0);
    setLastThought(null);
    setSessionReactionCount(null);
  }

  async function updateRoomBackground(file: File | undefined) {
    if (!file || !file.type.startsWith("image/")) return;
    try {
      const imageDataUrl = await resizeRoomBackground(file);
      saveRoomBackground(room.slug, imageDataUrl);
      setRoomBackground(imageDataUrl);
    } catch {
      // silently fail
    } finally {
      if (backgroundInputRef.current) backgroundInputRef.current.value = "";
    }
  }

  function removeRoomBackground() {
    clearRoomBackground(room.slug);
    setRoomBackground(null);
  }

  if (!anonymousUser) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <h1 className="sr-only">{room.name}</h1>
        <p className="text-fog">{copy.opening}</p>
        <RoomGuide lang={lang} open={false} room={room} />
      </main>
    );
  }

  const minutes = Math.floor(timer.remainingSec / 60);
  const seconds = String(timer.remainingSec % 60).padStart(2, "0");
  const visibleMessages = floatingMessages.filter(
    (item) => !mutedUsers.includes(item.message.anonymousUserId),
  );
  const reactionsReceived =
    sessionReactionCount ??
    floatingMessages
      .filter((item) => item.message.anonymousUserId === anonymousUser.id)
      .reduce((total, item) => total + item.message.reactions.length, 0);

  return (
    <MotionConfig reducedMotion="user">
    <main
      aria-label={copy.roomAria}
      className="fixed inset-0 overflow-hidden"
      onClick={handleSceneClick}
      onKeyDown={(event) => {
        if (room.isSilent) return;
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        pickTarget(getDefaultMessageTarget());
      }}
      tabIndex={0}
    >
      {/* Full screen scene */}
      <div className="absolute inset-0">
        <RitualObject
          backgroundImage={roomBackground}
          day={day}
          fullscreen
          isAccelerating={timer.isAccelerating}
          object={selectedObject}
          onFilterHoldEnd={timer.stopAccelerating}
          onFilterHoldStart={timer.startAccelerating}
          progress={timer.progress}
          roomSlug={room.slug}
        />
      </div>

      <AmbientCanvas intensity={timer.isAccelerating ? 2.2 : 1} />

      <RoomGuide lang={lang} onClose={() => setGuideOpen(false)} open={guideOpen} room={room} />

      <SharedAshtray label={copy.ashtrayLabel(todayCigaretteCount)} />

      {/* Top HUD */}
      <div
        className="absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-x-3 gap-y-3 px-4 py-4 sm:flex-nowrap sm:px-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-3">
          <Link
            aria-label={copy.backToRooms}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/15 bg-asphalt/45 text-mist backdrop-blur-md transition hover:bg-asphalt/70"
            href="/rooms"
          >
            <ArrowLeft size={18} aria-hidden />
          </Link>
          <div className="min-w-0 drop-shadow-[0_1px_8px_rgba(0,0,0,0.5)]">
            <h1 className="truncate font-display text-2xl font-black uppercase leading-none text-mist">{room.name}</h1>
            <p className="mt-1 truncate text-xs text-fog">
              <span className="hidden sm:inline">{anonymousUser.nickname}</span>
              <span className="mx-1.5 hidden h-1 w-1 rounded-full bg-fog/60 align-middle sm:inline-block" aria-hidden />
              {connectionStatus === "live"
                ? copy.online(onlineCount)
                : connectionStatus === "connecting"
                  ? copy.statusConnecting
                  : copy.statusUnavailable}
            </p>
          </div>
        </div>
        <div className="contents sm:flex sm:items-center sm:gap-4">
          <div className="order-last flex h-10 items-center divide-x divide-white/10 rounded-full border border-white/15 bg-asphalt/45 px-1 text-base text-mist sm:text-sm backdrop-blur-md max-sm:ml-auto sm:order-first">
            <Picker
              label={copy.objectLabel}
              onChange={setObjectKey}
              options={RITUAL_OBJECTS.map((object) => ({ label: object.name, value: object.key }))}
              value={objectKey}
            />
            <Picker
              label={copy.durationLabel}
              onChange={changeDuration}
              options={SESSION_DURATION_OPTIONS.map((seconds) => ({ label: copy.durationOption(seconds / 60), value: seconds }))}
              value={durationSec}
            />
            <input
              accept="image/*"
              className="sr-only"
              onChange={(event) => void updateRoomBackground(event.target.files?.[0])}
              ref={backgroundInputRef}
              type="file"
            />
            <button
              aria-label={copy.uploadBackground}
              className="inline-flex h-full w-10 items-center justify-center text-fog transition hover:text-mist"
              onClick={() => backgroundInputRef.current?.click()}
              type="button"
            >
              <ImagePlus size={16} aria-hidden />
            </button>
            <button
              aria-controls="room-guide"
              aria-expanded={guideOpen}
              aria-label={copy.aboutRoom}
              className="inline-flex h-full w-10 items-center justify-center text-fog transition hover:text-mist"
              onClick={() => setGuideOpen(true)}
              type="button"
            >
              <Info size={16} aria-hidden />
            </button>
            {roomBackground && (
              <button
                aria-label={copy.removeBackground}
                className="inline-flex h-full w-10 items-center justify-center text-fog transition hover:text-mist"
                onClick={removeRoomBackground}
                type="button"
              >
                <Trash2 size={15} aria-hidden />
              </button>
            )}
            <ShareCard compact lang={lang} onShare={trackShare} roomSlug={room.slug} thought={lastThought} />
          </div>
          <div
            aria-label={`${minutes}:${seconds}`}
            className={`font-display text-4xl font-black leading-none tabular-nums drop-shadow-[0_1px_10px_rgba(0,0,0,0.5)] ${
              timer.remainingSec > 0 && timer.remainingSec <= 10 ? "pulse-soft text-sodium" : "text-mist"
            }`}
            role="timer"
          >
            {minutes}:{seconds}
          </div>
        </div>
      </div>

      <div className="absolute inset-x-0 top-[132px] z-20 sm:top-[84px]">
        <InviteFriends lang={lang} roomSlug={room.slug} onShare={trackShare} />
      </div>

      {/* Progress bar */}
      <div className="absolute inset-x-0 bottom-0 z-10 h-[3px] bg-white/10">
        <div className="h-full bg-sodium transition-all duration-300" style={{ width: `${timer.progress * 100}%` }} />
      </div>

      {/* Floating messages */}
      <div className="pointer-events-none absolute inset-0 z-10">
        {visibleMessages.slice(isNarrow() ? -3 : -6).map((msg) => (
          <FloatingMessage
            anonymousUserId={anonymousUser.id}
            key={msg.message.id}
            lang={lang}
            message={msg}
            onMute={mute}
            onReact={react}
            onReport={report}
          />
        ))}
      </div>

      {/* Tap hint */}
      {/* Where the next thought will land */}
      {messageTarget && !room.isSilent && (
        <span
          aria-hidden
          className="pointer-events-none absolute z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 animate-pulse rounded-full bg-sodium/80 shadow-[0_0_14px_rgba(242,162,60,0.75)]"
          style={{ left: messageTarget.x, top: messageTarget.y }}
        />
      )}

      {droppedCount === 0 && (
        <div className={`pointer-events-none absolute inset-x-0 z-10 text-center ${room.isSilent ? "bottom-8" : "bottom-32"}`}>
          <p className="text-sm text-mist/70 drop-shadow">
            {room.isSilent ? copy.silentPlaceholder : copy.tapHint}
          </p>
          <p className="mt-1 text-xs text-mist/50 drop-shadow">
            {selectedObject.key === "cigarette" ? copy.holdFilterHint : copy.holdObjectHint}
          </p>
        </div>
      )}

      {/* Chat input overlay */}
      {!room.isSilent && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-asphalt/90 via-asphalt/40 to-transparent px-4 pb-6 pt-20">
          <form
            className="pointer-events-auto mx-auto flex max-w-xl flex-col gap-2"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                chatInputRef.current?.blur();
                setInputError(null);
              }
            }}
            onSubmit={send}
          >
            <div className="flex h-14 items-center gap-2 rounded-full border border-white/15 bg-asphalt/60 pl-5 pr-1.5 backdrop-blur-md transition focus-within:border-sodium/70">
              <input
                autoComplete="off"
                className="h-full min-w-0 flex-1 bg-transparent text-base text-mist sm:text-[15px] outline-none placeholder:text-fog/70"
                disabled={room.isSilent || isSending}
                maxLength={140}
                onChange={(event) => setInputBody(event.target.value)}
                placeholder={
                  room.isSilent
                    ? copy.silentPlaceholder
                    : roomText(room, lang).placeholder
                }
                ref={chatInputRef}
                value={inputBody}
              />
              <button
                aria-label={copy.sendThought}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sodium text-asphalt transition hover:bg-[#f7b55a] active:scale-95 disabled:opacity-40"
                disabled={room.isSilent || isSending || !activeSessionId}
                type="submit"
              >
                <Send size={18} aria-hidden />
              </button>
            </div>
            <div className="flex items-center justify-between px-5 text-xs">
              {inputError ? (
                <span className="text-ember">{inputError}</span>
              ) : (
                <span className="text-fog/80">{connectionStatus === "live" ? copy.liveRoom : copy.connectingRoom}</span>
              )}
              <span className="tabular-nums text-fog/80">{inputBody.length}/140</span>
            </div>
          </form>
        </div>
      )}

      {/* Session end modal */}
      {timer.isDone && (
        <motion.section
          animate={{ opacity: 1 }}
          className="fixed inset-0 z-40 grid place-items-center bg-asphalt/60 px-4 backdrop-blur-md"
          initial={{ opacity: 0 }}
          transition={{ duration: 0.6 }}
        >
          <motion.div
            animate="show"
            className="w-full max-w-md rounded-3xl border border-white/10 bg-slate/95 p-8 shadow-soft"
            initial="hidden"
            variants={{
              hidden: { opacity: 0, y: 28, scale: 0.96 },
              show: { opacity: 1, y: 0, scale: 1, transition: { type: "spring", stiffness: 140, damping: 18, delayChildren: 0.25, staggerChildren: 0.12 } },
            }}
          >
            <motion.h2 className="font-display text-6xl font-black uppercase leading-[0.85] text-mist" variants={riseIn}>
              {copy.endTitle}
            </motion.h2>
            <motion.p className="mt-6 text-lg text-mist" variants={riseIn}>{copy.endDropped(droppedCount)}</motion.p>
            <motion.p className="mt-1 text-fog" variants={riseIn}>
              {copy.endReactions(reactionsReceived)}
            </motion.p>
            <motion.div className="mt-8 flex flex-col gap-3" variants={riseIn}>
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button className="sm:flex-1" onClick={() => startAdBreak("take_another")} type="button">
                  <RotateCcw size={18} aria-hidden />
                  {copy.takeAnother}
                </Button>
                <Button className="sm:flex-1" onClick={() => startAdBreak("leave_lighter")} type="button" variant="secondary">
                  {copy.leaveLighter}
                </Button>
              </div>
              <ShareCard lang={lang} onShare={trackShare} roomSlug={room.slug} thought={lastThought} />
            </motion.div>
          </motion.div>
        </motion.section>
      )}

      {adBreak && (
        <AdBreak
          ad={adBreak.ad}
          key={`${adBreak.placement}-${adBreak.ad.id}`}
          lang={lang}
          onAdClick={trackAdClick}
          onDone={finishAdBreak}
          placement={adBreak.placement}
        />
      )}
    </main>
    </MotionConfig>
  );
}

// How many cigarettes everyone finished today, as a quiet line in the corner.
function SharedAshtray({ label }: { label: string }) {
  return (
    <p className="pointer-events-none absolute bottom-5 left-5 z-10 hidden text-xs text-fog/80 drop-shadow sm:block">
      {label}
    </p>
  );
}

function FloatingMessage({
  anonymousUserId,
  lang,
  message,
  onMute,
  onReact,
  onReport,
}: {
  anonymousUserId: string;
  lang: Lang;
  message: FloatingMsg;
  onMute: (anonymousUserId: string) => void;
  onReact: (messageId: string, reactionType: ReactionType) => void;
  onReport: (messageId: string, reason: ReportReason) => void;
}) {
  const isDisappearing = message.phase === "disappearing";
  const isMine = message.message.anonymousUserId === anonymousUserId;
  const isAmbient = message.message.id.startsWith(AMBIENT_PREFIX);
  const copy = t(lang);
  const seed = seedOf(message.message.id);
  const [picking, setPicking] = useState(false);

  return (
    <div
      className="pointer-events-auto absolute"
      onClick={(event) => event.stopPropagation()}
      style={{
        left: `${message.target.x}px`,
        maxWidth: "min(22rem, calc(100vw - 2rem))",
        top: `${message.target.y}px`,
        transform: "translate(-50%, -50%)",
      }}
    >
      <motion.div
        animate={isDisappearing ? undefined : { y: [0, -4, 0] }}
        transition={{ duration: 5 + seed * 3, ease: "easeInOut", repeat: Infinity, delay: seed * 2 }}
      >
      <motion.div
        className="relative max-w-full break-words rounded-2xl border border-white/10 bg-asphalt/60 px-5 py-3.5 text-center text-[15px] leading-snug text-mist shadow-soft backdrop-blur-md"
        initial={{ opacity: 0, y: 18, scale: 0.9, filter: "blur(6px)" }}
        animate={
          isDisappearing
            ? { opacity: 0, y: -30, scale: 0.93, filter: "blur(5px)" }
            : {
                opacity: 1,
                y: 0,
                scale: 1,
                filter: "blur(0px)",
                boxShadow: isAmbient
                  ? "0 0 0 0 rgba(242,162,60,0)"
                  : ["0 0 0 3px rgba(242,162,60,0.6)", "0 0 0 0 rgba(242,162,60,0)"],
              }
        }
        transition={
          isDisappearing
            ? { duration: 2, ease: "easeIn" }
            : {
                default: { type: "spring", stiffness: 170, damping: 16 },
                filter: { duration: 0.5 },
                boxShadow: { duration: 1.2, ease: "easeOut" },
              }
        }
        whileHover={{ scale: 1.03 }}
      >
        <p className="text-xs text-fog">
          {isMine ? copy.you : message.message.nickname}
        </p>
        <p className="mt-1">{message.message.body}</p>
        {!isMine && !isAmbient && (
          <MessageMenu
            lang={lang}
            onMute={() => onMute(message.message.anonymousUserId)}
            onReport={(reason) => onReport(message.message.id, reason)}
          />
        )}
        {!isAmbient && (
          <ReactionBar
            anonymousUserId={anonymousUserId}
            canReact={!isMine}
            label={copy.addReaction}
            onPick={(reactionType) => {
              onReact(message.message.id, reactionType);
              setPicking(false);
            }}
            onToggle={() => setPicking((open) => !open)}
            open={picking}
            reactions={message.message.reactions}
          />
        )}
        {isDisappearing && (
          <>
            <span className="ash-crumb ash-crumb-a" style={{ left: "18%", bottom: "-4px" }} />
            <span className="ash-crumb ash-crumb-b" style={{ left: "48%", bottom: "-3px" }} />
            <span className="ash-crumb ash-crumb-c" style={{ left: "72%", bottom: "-5px" }} />
            <span className="ash-crumb ash-crumb-a" style={{ left: "33%", bottom: "-2px", animationDelay: "0.2s" }} />
          </>
        )}
      </motion.div>
      </motion.div>
    </div>
  );
}

// Emoji reactions under a thought: counts so far, plus a button that opens the picker.
function ReactionBar({
  anonymousUserId,
  canReact,
  label,
  onPick,
  onToggle,
  open,
  reactions,
}: {
  anonymousUserId: string;
  canReact: boolean;
  label: string;
  onPick: (reactionType: ReactionType) => void;
  onToggle: () => void;
  open: boolean;
  reactions: SharedMessage["reactions"];
}) {
  const counts = REACTIONS.map((reactionType) => ({
    active: reactions.some((r) => r.reaction_type === reactionType && r.anonymous_user_id === anonymousUserId),
    count: reactions.filter((r) => r.reaction_type === reactionType).length,
    reactionType,
  }));
  const given = counts.filter((item) => item.count > 0);
  if (!canReact && given.length === 0) return null;

  return (
    <div className="mt-2.5">
      <div className="flex flex-wrap items-center justify-center gap-1">
        {given.map(({ active, count, reactionType }) => (
          <motion.span
            animate={{ scale: 1 }}
            className={`inline-flex h-7 items-center gap-1 rounded-full px-2 text-sm ${active ? "bg-sodium/25 text-mist" : "bg-white/10 text-fog"}`}
            initial={{ scale: 1.4 }}
            key={`${reactionType}-${count}`}
            transition={{ type: "spring", stiffness: 400, damping: 12 }}
          >
            <span aria-hidden>{REACTION_EMOJI[reactionType]}</span>
            <span className="text-xs tabular-nums">{count}</span>
          </motion.span>
        ))}
        {canReact && (
          <button
            aria-expanded={open}
            aria-label={label}
            className={`inline-flex h-7 w-9 items-center justify-center rounded-full transition focus-visible:ring-2 focus-visible:ring-sodium ${
              open ? "bg-sodium text-asphalt" : "bg-white/10 text-fog hover:bg-white/20 hover:text-mist"
            }`}
            onClick={onToggle}
            type="button"
          >
            <SmilePlus size={15} aria-hidden />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {canReact && open && (
          <motion.div
            animate={{ height: "auto", opacity: 1 }}
            className="overflow-hidden"
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <div className="mt-2 flex justify-center gap-1">
              {counts.map(({ active, reactionType }, index) => (
                <motion.button
                  animate={{ opacity: 1, y: 0 }}
                  aria-label={reactionType}
                  aria-pressed={active}
                  className={`inline-flex h-10 w-10 items-center justify-center rounded-full text-xl transition focus-visible:ring-2 focus-visible:ring-sodium ${
                    active ? "bg-sodium/30" : "hover:bg-white/15"
                  }`}
                  initial={{ opacity: 0, y: 8 }}
                  key={reactionType}
                  onClick={() => onPick(reactionType)}
                  transition={{ delay: index * 0.03 }}
                  type="button"
                  whileHover={{ scale: 1.2 }}
                  whileTap={{ scale: 0.8 }}
                >
                  {REACTION_EMOJI[reactionType]}
                </motion.button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function isAmbientMessage(item: FloatingMsg) {
  return item.message.id.startsWith(AMBIENT_PREFIX);
}

// Puts a real thought on screen; ambient lines make room by fading out.
function showMessage(
  current: FloatingMsg[],
  message: SharedMessage,
  target: MessageTarget,
  now = Date.now(),
): FloatingMsg[] {
  if (current.some((item) => item.message.id === message.id)) return current;
  const rest = current.map((item) => (isAmbientMessage(item) ? fadeOut(item, now) : item));
  return [...rest, { message, phase: "visible" as const, hideAt: now + MESSAGE_VISIBLE_MS, target }].slice(-6);
}

// Decorative thought shown while the room is quiet. It carries the AMBIENT_PREFIX
// so it stays out of reactions, reports, and the DB.
function createAmbientMessage(roomSlug: string, body: string, now: number): FloatingMsg {
  const id = `${AMBIENT_PREFIX}${now}`;
  return {
    message: {
      id,
      roomSlug,
      sessionId: null,
      anonymousUserId: id,
      nickname: createNickname(),
      body,
      createdAt: new Date(now).toISOString(),
      reactions: [],
    },
    phase: "visible" as const,
    hideAt: now + AMBIENT_VISIBLE_MS,
    target: getRandomMessageTarget(),
  };
}

// Bubbles are centered on their target and can be up to 22rem wide, so the
// margin has to cover half a bubble or the text runs off screen.
function getHorizontalMargin() {
  return Math.min(184, window.innerWidth * 0.4);
}

function getMessageTarget(x: number, y: number): MessageTarget {
  const horizontalMargin = getHorizontalMargin();

  return {
    x: clamp(x, horizontalMargin, window.innerWidth - horizontalMargin),
    y: clearOfObject(clamp(y, 72, window.innerHeight - INPUT_CLEARANCE)),
  };
}

function getDefaultMessageTarget(): MessageTarget {
  return {
    x: window.innerWidth / 2,
    y: clearOfObject(window.innerHeight * 0.55),
  };
}

function getRandomMessageTarget(): MessageTarget {
  const horizontalMargin = getHorizontalMargin();
  return {
    x: clamp(
      window.innerWidth * (0.2 + Math.random() * 0.6),
      horizontalMargin,
      window.innerWidth - horizontalMargin,
    ),
    y: clearOfObject(clamp(window.innerHeight * (0.24 + Math.random() * 0.48), 96, window.innerHeight - 140)) +
      (isNarrow() ? (Math.random() - 0.5) * 40 : 0),
  };
}

function isNarrow() {
  return typeof window !== "undefined" && window.innerWidth < 640;
}

// On phones every bubble spans the middle of the screen, so they go above the
// cigarette tip or below the filter instead of covering it (and its hold target).
// The cigarette is drawn from about 90px above centre to 135px below it.
// The message input is always open at the bottom; thoughts land above it.
const INPUT_CLEARANCE = 160;

function clearOfObject(y: number) {
  if (!isNarrow()) return y;
  const height = window.innerHeight;
  const hudBottom = 184;
  const above = Math.max(hudBottom, height / 2 - 155);
  const below = Math.min(height - INPUT_CLEARANCE, height / 2 + 200);
  const clamped = clamp(y, hudBottom, height - INPUT_CLEARANCE);
  if (clamped <= above || clamped >= below) return clamped;
  return clamped - above < below - clamped ? above : below;
}

function clamp(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function resizeRoomBackground(file: File) {
  return new Promise<string>((resolve, reject) => {
    const imageUrl = URL.createObjectURL(file);
    const image = document.createElement("img");

    image.onload = () => {
      URL.revokeObjectURL(imageUrl);
      const maxSize = 1600;
      const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) {
        reject(new Error("Canvas is unavailable."));
        return;
      }
      context.drawImage(image, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };

    image.onerror = () => {
      URL.revokeObjectURL(imageUrl);
      reject(new Error("Image could not be loaded."));
    };

    image.src = imageUrl;
  });
}
