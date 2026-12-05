import type { Mock } from "vitest";

/** The mock's next call stays pending until `finish` or `fail`. */
export function held<T>(mock: Mock) {
  const settle = { finish: (_value: T) => {}, fail: (_error: Error) => {} };
  mock.mockImplementationOnce(() => new Promise<T>((resolve, reject) => {
    settle.finish = resolve;
    settle.fail = reject;
  }));
  return settle;
}
