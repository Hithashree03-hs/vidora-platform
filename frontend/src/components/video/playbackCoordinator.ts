const CHANNEL_NAME = "vidora:video-playback:v1";
const STORAGE_KEY = "vidora:video-playback:v1:signal";
const MESSAGE_VERSION = 1;
const MAX_RECENT_MESSAGES = 128;

type PlaybackSignal = {
  version: 1;
  type: "PLAYBACK_STARTED";
  tabId: string;
  playerId: string;
  messageId: string;
};

type ChannelMessageEvent = { data: unknown };
type ChannelListener = (event: ChannelMessageEvent) => void;

type BroadcastChannelLike = {
  postMessage: (message: PlaybackSignal) => void;
  addEventListener: (type: "message", listener: ChannelListener) => void;
  removeEventListener: (type: "message", listener: ChannelListener) => void;
  close: () => void;
};

export type PlaybackCoordinatorPlatform = {
  createChannel?: () => BroadcastChannelLike | null;
  subscribeStorage?: (listener: (serializedMessage: string) => void) => () => void;
  publishStorage?: (serializedMessage: string) => void;
  createId?: () => string;
};

export type VidoraPlaybackRegistration = {
  claimPlayback: () => void;
  unregister: () => void;
};

function createId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Use a non-sensitive local identifier in older or restricted runtimes.
  }
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

function createBrowserPlatform(): PlaybackCoordinatorPlatform {
  return {
    createId,
    createChannel: () => {
      if (typeof globalThis.BroadcastChannel !== "function") return null;
      try {
        return new globalThis.BroadcastChannel(CHANNEL_NAME) as unknown as BroadcastChannelLike;
      } catch {
        return null;
      }
    },
    subscribeStorage: (listener) => {
      if (typeof window === "undefined") return () => {};
      const handleStorage = (event: StorageEvent) => {
        if (event.key === STORAGE_KEY && typeof event.newValue === "string") {
          listener(event.newValue);
        }
      };
      window.addEventListener("storage", handleStorage);
      return () => window.removeEventListener("storage", handleStorage);
    },
    publishStorage: (serializedMessage) => {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(STORAGE_KEY, serializedMessage);
      } catch {
        // Storage may be disabled; BroadcastChannel remains available where supported.
      }
    },
  };
}

function parsePlaybackSignal(value: unknown): PlaybackSignal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  if (
    message.version !== MESSAGE_VERSION ||
    message.type !== "PLAYBACK_STARTED" ||
    typeof message.tabId !== "string" ||
    message.tabId.length === 0 ||
    message.tabId.length > 128 ||
    typeof message.playerId !== "string" ||
    message.playerId.length === 0 ||
    message.playerId.length > 128 ||
    typeof message.messageId !== "string" ||
    message.messageId.length === 0 ||
    message.messageId.length > 128
  ) {
    return null;
  }
  return message as PlaybackSignal;
}

export function createVidoraPlaybackCoordinator(
  platform: PlaybackCoordinatorPlatform = createBrowserPlatform(),
) {
  const tabId = (platform.createId ?? createId)();
  const players = new Map<string, { pause: () => void; active: boolean }>();
  const recentMessageIds = new Set<string>();
  const recentMessageQueue: string[] = [];
  let channel: BroadcastChannelLike | null = null;
  let removeStorageListener: (() => void) | null = null;

  const pausePlayers = (exceptPlayerId?: string) => {
    for (const [playerId, registration] of players) {
      if (playerId === exceptPlayerId) continue;
      try {
        if (registration.active) registration.pause();
      } catch {
        // A broken player must not prevent the other Vidora players from pausing.
      }
    }
  };

  const rememberMessage = (messageId: string): boolean => {
    if (recentMessageIds.has(messageId)) return false;
    recentMessageIds.add(messageId);
    recentMessageQueue.push(messageId);
    if (recentMessageQueue.length > MAX_RECENT_MESSAGES) {
      const expired = recentMessageQueue.shift();
      if (expired) recentMessageIds.delete(expired);
    }
    return true;
  };

  const receive = (value: unknown) => {
    const message = parsePlaybackSignal(value);
    if (!message || message.tabId === tabId || !rememberMessage(message.messageId)) return;
    pausePlayers();
  };

  const handleChannelMessage: ChannelListener = (event) => receive(event.data);
  const handleStorageMessage = (serializedMessage: string) => {
    try {
      receive(JSON.parse(serializedMessage) as unknown);
    } catch {
      // Ignore malformed same-origin storage messages.
    }
  };

  const startListening = () => {
    let openedChannel: BroadcastChannelLike | null = null;
    try {
      openedChannel = platform.createChannel?.() ?? null;
      openedChannel?.addEventListener("message", handleChannelMessage);
      channel = openedChannel;
    } catch {
      try {
        openedChannel?.close();
      } catch {
        // Continue with the storage fallback.
      }
      channel = null;
    }
    try {
      removeStorageListener = platform.subscribeStorage?.(handleStorageMessage) ?? null;
    } catch {
      removeStorageListener = null;
    }
  };

  const stopListening = () => {
    if (channel) {
      try {
        channel.removeEventListener("message", handleChannelMessage);
        channel.close();
      } catch {
        // Continue removing the storage listener even if a channel is already closed.
      }
      channel = null;
    }
    try {
      removeStorageListener?.();
    } catch {
      // A platform cleanup failure must not retain local player callbacks.
    }
    removeStorageListener = null;
    recentMessageIds.clear();
    recentMessageQueue.length = 0;
  };

  const publish = (message: PlaybackSignal) => {
    try {
      channel?.postMessage(message);
    } catch {
      // Fall through to the storage transport.
    }
    try {
      platform.publishStorage?.(JSON.stringify(message));
    } catch {
      // Tab communication is best effort where both browser transports are restricted.
    }
  };

  return {
    register(pause: () => void): VidoraPlaybackRegistration {
      const playerId = (platform.createId ?? createId)();
      const registration = { pause, active: true };
      players.set(playerId, registration);
      if (players.size === 1) startListening();

      return {
        claimPlayback: () => {
          if (!registration.active) return;
          pausePlayers(playerId);
          publish({
            version: MESSAGE_VERSION,
            type: "PLAYBACK_STARTED",
            tabId,
            playerId,
            messageId: (platform.createId ?? createId)(),
          });
        },
        unregister: () => {
          if (!registration.active) return;
          registration.active = false;
          players.delete(playerId);
          if (players.size === 0) stopListening();
        },
      };
    },
  };
}

export const vidoraPlaybackCoordinator = createVidoraPlaybackCoordinator();
