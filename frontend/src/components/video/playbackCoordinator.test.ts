import { describe, expect, it, vi } from "vitest";
import {
  createVidoraPlaybackCoordinator,
  type PlaybackCoordinatorPlatform,
} from "./playbackCoordinator";

type TestMessage = { data: unknown };
type TestListener = (event: TestMessage) => void;

class BroadcastHub {
  private readonly channels = new Set<TestChannel>();

  createChannel(): TestChannel {
    const channel = new TestChannel(this);
    this.channels.add(channel);
    return channel;
  }

  remove(channel: TestChannel) {
    this.channels.delete(channel);
  }

  send(source: TestChannel, message: unknown) {
    for (const channel of this.channels) {
      if (channel !== source) channel.receive(message);
    }
  }
}

class TestChannel {
  private listener: TestListener | null = null;
  closed = false;

  constructor(private readonly hub: BroadcastHub) {}

  postMessage(message: unknown) {
    this.hub.send(this, message);
  }

  addEventListener(_type: "message", listener: TestListener) {
    this.listener = listener;
  }

  removeEventListener(_type: "message", listener: TestListener) {
    if (this.listener === listener) this.listener = null;
  }

  close() {
    this.closed = true;
    this.hub.remove(this);
  }

  receive(message: unknown) {
    this.listener?.({ data: message });
  }
}

class StorageHub {
  private readonly listeners = new Map<string, Set<(serialized: string) => void>>();

  listenerCount(tab: string): number {
    return this.listeners.get(tab)?.size ?? 0;
  }

  platform(tab: string, idSequence: string[]): PlaybackCoordinatorPlatform {
    const listeners = this.listeners.get(tab) ?? new Set<(serialized: string) => void>();
    this.listeners.set(tab, listeners);
    return {
      createId: () => idSequence.shift() ?? tab + "-generated",
      subscribeStorage: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      publishStorage: (serialized) => {
        for (const [otherTab, otherListeners] of this.listeners) {
          if (otherTab === tab) continue;
          for (const listener of otherListeners) listener(serialized);
        }
      },
    };
  }
}

function platformWithHub(hub: BroadcastHub, tab: string, ids: string[]): PlaybackCoordinatorPlatform {
  return {
    createId: () => ids.shift() ?? tab + "-generated",
    createChannel: () => hub.createChannel(),
  };
}

describe("Vidora single-playback coordination", () => {
  it("pauses only other registered Vidora players in the same tab", () => {
    const coordinator = createVidoraPlaybackCoordinator({
      createId: (() => {
        let id = 0;
        return () => "same-tab-" + ++id;
      })(),
    });
    const firstPause = vi.fn();
    const secondPause = vi.fn();
    const unrelatedMediaPause = vi.fn();
    const first = coordinator.register(firstPause);
    const second = coordinator.register(secondPause);

    second.claimPlayback();

    expect(firstPause).toHaveBeenCalledTimes(1);
    expect(secondPause).not.toHaveBeenCalled();
    expect(unrelatedMediaPause).not.toHaveBeenCalled();

    first.unregister();
    second.unregister();
  });

  it("pauses all Vidora player types in another tab when playback starts", () => {
    const hub = new BroadcastHub();
    const firstTab = createVidoraPlaybackCoordinator(platformWithHub(hub, "tab-a", ["a-tab", "a-html5", "a-youtube"]));
    const secondTab = createVidoraPlaybackCoordinator(platformWithHub(hub, "tab-b", ["b-tab", "b-player"]));
    const html5Pause = vi.fn();
    const youtubePause = vi.fn();
    const secondTabPause = vi.fn();
    const tabAHtml5 = firstTab.register(html5Pause);
    const tabAYoutube = firstTab.register(youtubePause);
    const tabBPlayer = secondTab.register(secondTabPause);

    tabBPlayer.claimPlayback();

    expect(html5Pause).toHaveBeenCalledTimes(1);
    expect(youtubePause).toHaveBeenCalledTimes(1);
    expect(secondTabPause).not.toHaveBeenCalled();

    tabAHtml5.unregister();
    tabAYoutube.unregister();
    tabBPlayer.unregister();
  });

  it("uses storage events when BroadcastChannel is unavailable", () => {
    const hub = new StorageHub();
    const tabA = createVidoraPlaybackCoordinator(hub.platform("tab-a", ["a-tab", "a-player"]));
    const tabB = createVidoraPlaybackCoordinator(hub.platform("tab-b", ["b-tab", "b-player"]));
    const tabAPause = vi.fn();
    const tabBPause = vi.fn();
    const playerA = tabA.register(tabAPause);
    const playerB = tabB.register(tabBPause);

    playerA.claimPlayback();

    expect(tabBPause).toHaveBeenCalledTimes(1);
    expect(tabAPause).not.toHaveBeenCalled();

    playerA.unregister();
    playerB.unregister();
    expect(hub.listenerCount("tab-a")).toBe(0);
    expect(hub.listenerCount("tab-b")).toBe(0);
  });

  it("ignores malformed messages and releases the channel after final unregister", () => {
    const hub = new BroadcastHub();
    const channel = hub.createChannel();
    const channelPlatform: PlaybackCoordinatorPlatform = {
      createId: (() => {
        const ids = ["tab-a", "player-a"];
        return () => ids.shift() ?? "generated";
      })(),
      createChannel: () => channel,
    };
    const coordinator = createVidoraPlaybackCoordinator(channelPlatform);
    const pause = vi.fn();
    const registration = coordinator.register(pause);

    channel.receive({ type: "PLAYBACK_STARTED", tabId: "other", playerId: "p" });
    expect(pause).not.toHaveBeenCalled();

    registration.unregister();
    expect(channel.closed).toBe(true);
    channel.receive({ version: 1, type: "PLAYBACK_STARTED", tabId: "other", playerId: "p", messageId: "m" });
    expect(pause).not.toHaveBeenCalled();
  });

  it("does not publish after a player unregisters", () => {
    const postMessage = vi.fn();
    const channel = {
      postMessage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      close: vi.fn(),
    } as unknown as TestChannel;
    const coordinator = createVidoraPlaybackCoordinator({
      createId: (() => {
        const ids = ["tab", "player"];
        return () => ids.shift() ?? "message";
      })(),
      createChannel: () => channel,
    });
    const registration = coordinator.register(vi.fn());

    registration.unregister();
    registration.claimPlayback();

    expect(postMessage).not.toHaveBeenCalled();
  });
});
