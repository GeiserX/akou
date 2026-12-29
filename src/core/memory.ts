/**
 * The memory akou needs to record a call and transcribe it, and what it says on a computer with
 * less. Pure: the window and the command line share it.
 */

/** Measured on Linux with the default models: akou alone took up to 3.8 GB during a short call. */
export const MIN_MEMORY_GB = 6;

/** The sentence for a computer with too little memory, or null when it has enough or is not known. */
export function lowMemory(memoryGb: number | undefined): string | null {
  // The system reports a little less than is fitted: a 6 GB computer reads as 5.7.
  if (memoryGb === undefined || Math.round(memoryGb) >= MIN_MEMORY_GB) return null;
  return `This computer has ${Math.round(memoryGb)} GB of memory, and akou needs about ${MIN_MEMORY_GB} GB. The system may close akou during a call.`;
}
