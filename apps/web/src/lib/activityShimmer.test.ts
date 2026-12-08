import { describe, expect, it, vi } from "vite-plus/test";
import {
  ACTIVITY_SHIMMER_CYCLE_MS,
  ACTIVITY_SHIMMER_SWEEP_MS,
  observeActivityShimmer,
} from "./activityShimmer";

interface MockAnimation {
  startTime: number | null;
  onfinish: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
}

function createFakeEnvironment() {
  let intersectionCallback: IntersectionObserverCallback | null = null;
  let observerInstance: IntersectionObserver | null = null;
  const mediaListeners = new Map<string, Set<() => void>>();
  const mediaMatches = new Map<string, boolean>([
    ["(prefers-reduced-motion: reduce)", false],
    ["(forced-colors: active)", false],
  ]);
  const docListeners = new Map<string, Set<() => void>>();
  let visibilityState: DocumentVisibilityState = "visible";
  const rafQueue: FrameRequestCallback[] = [];
  let nextRafId = 1;
  const cancelledRafs = new Set<number>();

  class FakeIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      intersectionCallback = callback;
      observerInstance = this as unknown as IntersectionObserver;
    }
    observe() {}
    unobserve() {}
    disconnect() {
      intersectionCallback = null;
      observerInstance = null;
    }
  }

  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({
      get matches() {
        return mediaMatches.get(query) ?? false;
      },
      addEventListener: (_type: string, listener: () => void) => {
        let set = mediaListeners.get(query);
        if (!set) {
          set = new Set();
          mediaListeners.set(query, set);
        }
        set.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        mediaListeners.get(query)?.delete(listener);
      },
    }),
  });
  vi.stubGlobal("document", {
    get visibilityState() {
      return visibilityState;
    },
    timeline: { currentTime: 1000 },
    addEventListener: (type: string, listener: () => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      docListeners.get(type)?.delete(listener);
    },
  });
  vi.stubGlobal("getComputedStyle", (el: { dir?: string }) => ({
    direction: el.dir === "rtl" ? "rtl" : "ltr",
  }));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafQueue.push((time) => {
      if (!cancelledRafs.has(id)) cb(time);
    });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelledRafs.add(id);
  });

  return {
    emitIntersection(target: Element, isIntersecting: boolean) {
      if (!intersectionCallback || !observerInstance) return;
      intersectionCallback(
        [{ target, isIntersecting } as unknown as IntersectionObserverEntry],
        observerInstance,
      );
    },
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      for (const listener of docListeners.get("visibilitychange") ?? []) listener();
    },
    setMedia(query: string, matches: boolean) {
      mediaMatches.set(query, matches);
      for (const listener of mediaListeners.get(query) ?? []) listener();
    },
    flushRaf() {
      const batch = rafQueue.splice(0);
      for (const cb of batch) cb(1000);
    },
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
    },
  };
}

function createShimmerDom(options: { hostWidth?: number; bandWidth?: number; dir?: string } = {}) {
  const { hostWidth = 240, bandWidth = 72, dir = "ltr" } = options;
  const outerAnims: MockAnimation[] = [];
  const counterAnims: MockAnimation[] = [];
  const alignedVars = new Map<string, string>();

  const makeAnimate = (bucket: MockAnimation[]) =>
    vi.fn((keyframes: Keyframe[], opts: KeyframeAnimationOptions) => {
      const anim: MockAnimation = {
        startTime: null,
        onfinish: null,
        cancel: vi.fn(),
        keyframes,
        options: opts,
      };
      bucket.push(anim);
      return anim as unknown as Animation;
    });

  const host = {
    clientWidth: hostWidth,
    dir,
    isConnected: true,
    getBoundingClientRect: () => ({ width: hostWidth }),
  } as unknown as HTMLElement;

  const aligned = {
    style: {
      setProperty: (name: string, value: string) => alignedVars.set(name, value),
    },
  } as unknown as HTMLElement;

  const counter = {
    style: { willChange: "" },
    animate: makeAnimate(counterAnims),
  } as unknown as HTMLElement;

  const outer = {
    parentElement: host,
    offsetWidth: bandWidth,
    isConnected: true,
    style: { willChange: "" },
    animate: makeAnimate(outerAnims),
    querySelector: (selector: string) => {
      if (selector === "[data-shimmer-counter]") return counter;
      if (selector === "[data-shimmer-aligned]") return aligned;
      return null;
    },
  } as unknown as HTMLElement;

  return { host, outer, counter, aligned, outerAnims, counterAnims, alignedVars };
}

describe("observeActivityShimmer", () => {
  it("runs finite synchronized compositor sweeps and stays idle between pulses", () => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    using env = createFakeEnvironment();

    const dom = createShimmerDom({ hostWidth: 240, bandWidth: 72 });
    const cleanup = observeActivityShimmer(dom.outer)!;

    env.flushRaf();
    expect(dom.outerAnims).toHaveLength(0);

    env.emitIntersection(dom.host, true);
    env.flushRaf();

    expect(dom.outerAnims).toHaveLength(1);
    expect(dom.counterAnims).toHaveLength(1);
    expect(dom.alignedVars.get("--shimmer-host-width")).toBe("240px");
    expect(dom.outer.style.willChange).toBe("transform");
    expect(dom.counter.style.willChange).toBe("transform");
    expect(dom.outerAnims[0]!.options).toMatchObject({
      duration: ACTIVITY_SHIMMER_SWEEP_MS,
      easing: "linear",
      iterations: 1,
      fill: "none",
    });
    expect(dom.outerAnims[0]!.startTime).toBe(1000);
    expect(dom.counterAnims[0]!.startTime).toBe(1000);
    expect(dom.outerAnims[0]!.keyframes).toEqual([
      { transform: "translateX(-72px)" },
      { transform: "translateX(240px)" },
    ]);
    expect(dom.counterAnims[0]!.keyframes).toEqual([
      { transform: "translateX(72px)" },
      { transform: "translateX(-240px)" },
    ]);

    dom.outerAnims[0]!.onfinish?.();
    expect(dom.outerAnims[0]!.cancel).toHaveBeenCalledOnce();
    expect(dom.counterAnims[0]!.cancel).toHaveBeenCalledOnce();
    expect(dom.outer.style.willChange).toBe("");
    expect(dom.counter.style.willChange).toBe("");

    vi.advanceTimersByTime(ACTIVITY_SHIMMER_CYCLE_MS - 1);
    env.flushRaf();
    expect(dom.outerAnims).toHaveLength(1);

    vi.advanceTimersByTime(1);
    env.flushRaf();
    expect(dom.outerAnims).toHaveLength(2);

    cleanup();
    expect(dom.outerAnims[1]!.cancel).toHaveBeenCalledOnce();
    expect(dom.counterAnims[1]!.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sweeps right-to-left for RTL hosts and halts under reduced motion or hidden tab", () => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    using env = createFakeEnvironment();

    const dom = createShimmerDom({ hostWidth: 180, bandWidth: 72, dir: "rtl" });
    const cleanup = observeActivityShimmer(dom.outer)!;

    env.emitIntersection(dom.host, true);
    env.flushRaf();

    expect(dom.outerAnims[0]!.keyframes).toEqual([
      { transform: "translateX(180px)" },
      { transform: "translateX(-72px)" },
    ]);
    expect(dom.counterAnims[0]!.keyframes).toEqual([
      { transform: "translateX(-180px)" },
      { transform: "translateX(72px)" },
    ]);

    env.setVisibility("hidden");
    expect(dom.outerAnims[0]!.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    env.setMedia("(prefers-reduced-motion: reduce)", true);
    env.setVisibility("visible");
    env.flushRaf();
    expect(dom.outerAnims).toHaveLength(1);

    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});
