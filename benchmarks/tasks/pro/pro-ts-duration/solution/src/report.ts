import { formatDuration } from "./duration.ts";

export function jobLine(name: string, seconds: number): string {
  return name + ": " + formatDuration(seconds);
}
