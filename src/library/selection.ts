import { useSyncExternalStore } from "react";
import type { Selection } from "./types";

export type Span = [number, number];
export function union(spans: Span[]): Span[] {
  const result: Span[] = [];
  for (const [a, b] of spans.slice().sort((x, y) => x[0] - y[0])) {
    const tail = result.at(-1);
    if (tail && a <= tail[1]) tail[1] = Math.max(b, tail[1]);
    else if (b > a) result.push([a, b]);
  }
  return result;
}
export function includes(spans: Span[], i: number) {
  let lo = 0,
    hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid][1] <= i) lo = mid + 1;
    else hi = mid;
  }
  return lo < spans.length && spans[lo][0] <= i;
}
export function exclude(spans: Span[], i: number): Span[] {
  return spans
    .flatMap(([a, b]): Span[] =>
      i < a || i >= b
        ? [[a, b]]
        : [
            [a, i],
            [i + 1, b],
          ],
    )
    .filter(([a, b]) => a < b);
}
export interface Pick {
  spans: Span[];
  count: number;
  focus?: Selection;
  anchor: number;
  revision: number;
}
const empty: Pick = { spans: [], count: 0, anchor: -1, revision: 0 };
// Only the viewport, inspector, status count and action bar subscribe.
export class Picks {
  private value = empty;
  private subscribers = new Set<() => void>();
  read = () => this.value;
  subscribe = (fn: () => void) => {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  };
  private emit(next: Pick) {
    this.value = next;
    this.subscribers.forEach((fn) => fn());
  }
  clear = () => {
    if (this.value !== empty) this.emit(empty);
  };
  set(
    spans: Span[],
    revision: number,
    focus?: Selection,
    anchor = focus?.index ?? -1,
  ) {
    const count = spans.reduce((n, [a, b]) => n + b - a, 0);
    if (count) this.emit({ count, spans, revision, focus, anchor });
    else this.clear();
  }
  pick(next: Selection, revision: number, extend = false, toggle = false) {
    const { index: i } = next,
      old = this.value;
    if (extend && old.anchor >= 0) {
      const r: Span = [Math.min(i, old.anchor), Math.max(i, old.anchor) + 1];
      this.set(
        toggle ? union([...old.spans, r]) : [r],
        revision,
        next,
        old.anchor,
      );
    } else if (toggle && includes(old.spans, i)) {
      this.set(
        exclude(old.spans, i),
        revision,
        old.focus?.index === i ? undefined : old.focus,
      );
    } else
      this.set(
        toggle ? union([...old.spans, [i, i + 1]]) : [[i, i + 1]],
        revision,
        next,
      );
  }
}
export function usePick(store: Picks) {
  return useSyncExternalStore(store.subscribe, store.read);
}
