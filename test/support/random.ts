/** Choices that are the same for the same seed. */
export function randomFrom(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const upTo = (n: number) => 1 + Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const several = (n: number, make: () => string, by: string) =>
    Array.from({ length: upTo(n) }, make).join(by);
  return { random, upTo, pick, several };
}
