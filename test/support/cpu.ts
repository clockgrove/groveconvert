type Usage = { user: number; system: number };
const ms = ({ user, system }: Usage): number => (user + system) / 1000;

/** The milliseconds this thread computes from now on. A wait, a worker or a busy machine adds little. */
export function threadTime(): () => number {
  const from = process.threadCpuUsage();
  return () => ms(process.threadCpuUsage(from));
}

/** The milliseconds this process computes from now on, in all its threads. */
export function processTime(): () => number {
  const from = process.cpuUsage();
  return () => ms(process.cpuUsage(from));
}
