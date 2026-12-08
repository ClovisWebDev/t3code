import { expect, it, vi } from "vite-plus/test";
import {
  SHIMMER_PAUSE_MS,
  SHIMMER_SWEEP_MS,
  startShimmerCycle,
  type ShimmerDriver,
} from "./work-shimmer-cycle";

it("runs one native sweep, stays quiet through the pause, and stops cleanly", () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();

  let resets = 0;
  let stops = 0;
  const durations: number[] = [];
  let completeActive: ((finished: boolean) => void) | null = null;

  const driver: ShimmerDriver = {
    reset: () => {
      resets += 1;
    },
    sweep: (durationMs, onComplete) => {
      durations.push(durationMs);
      completeActive = onComplete;
      return () => {
        stops += 1;
        const finish = completeActive;
        completeActive = null;
        finish?.(false);
      };
    },
  };

  const stop = startShimmerCycle(driver);

  // Immediately resets and starts the first native sweep.
  expect(resets).toBe(1);
  expect(durations).toEqual([SHIMMER_SWEEP_MS]);
  expect(vi.getTimerCount()).toBe(0);

  // Native sweep completes -> enters quiet pause with zero active sweeps.
  completeActive!(true);
  completeActive = null;
  expect(vi.getTimerCount()).toBe(1);

  vi.advanceTimersByTime(SHIMMER_PAUSE_MS - 1);
  expect(durations).toHaveLength(1);

  // Pause ends -> resets and launches the second native sweep.
  vi.advanceTimersByTime(1);
  expect(resets).toBe(2);
  expect(durations).toEqual([SHIMMER_SWEEP_MS, SHIMMER_SWEEP_MS]);
  expect(vi.getTimerCount()).toBe(0);

  // Cleanup stops the in-flight sweep, resets, and schedules no follow-up timers.
  stop();
  expect(stops).toBe(1);
  expect(resets).toBe(3);
  expect(vi.getTimerCount()).toBe(0);

  vi.advanceTimersByTime((SHIMMER_SWEEP_MS + SHIMMER_PAUSE_MS) * 2);
  expect(durations).toHaveLength(2);
});
