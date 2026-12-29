import { createRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { defaultQuery, type Library } from "../library/types";
import { SearchBox } from "./Search";
import { Discovery, type useSearch } from "./store";

it("keeps newer keystrokes when an earlier debounce commits late and restores history", () => {
  vi.useFakeTimers();
  const input = createRef<HTMLInputElement>();
  const execute = vi.fn((text: string) => ({ ...defaultQuery, text }));
  const view = (options: typeof defaultQuery) => (
    <Discovery.Provider
      value={
        {
          lib: { session: 1 } as Library,
          execute,
          options,
          prefs: { delay: 20 },
        } as unknown as ReturnType<typeof useSearch>
      }
    >
      <SearchBox input={input} />
    </Discovery.Provider>
  );
  const root = render(view(defaultQuery));
  try {
    const enter = (value: string) =>
      fireEvent.change(input.current!, { target: { value } });
    enter("sols");
    act(() => vi.advanceTimersByTime(20));
    const earlier = execute.mock.results[0].value;
    enter("solstice");
    root.rerender(view(earlier));
    expect(input.current!.value).toBe("solstice");
    act(() => vi.advanceTimersByTime(20));
    expect(execute).toHaveBeenLastCalledWith("solstice");
    root.rerender(view(execute.mock.results[1].value));
    root.rerender(view(earlier));
    expect(input.current!.value).toBe("sols");
  } finally {
    root.unmount();
    vi.useRealTimers();
  }
});
