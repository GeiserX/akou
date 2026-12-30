/**
 * Keeps macOS from napping akou while it works on a call (docs/TRAPS.md "App Nap during a call").
 *
 * With the screen locked or dark, macOS takes an app with nothing on screen for idle: about a
 * minute later the whole process runs at the lowest CPU priority, the recognition Workers with it,
 * and on a busy Mac the live transcript stops until the screen is back. The capture helper is not
 * an app, so it is never napped and no audio is lost. An `NSProcessInfo` activity tells macOS that
 * the work is the user's. Held only while a call needs it, so an idle akou still naps.
 */

import { dlopen, FFIType, type Pointer } from "bun:ffi";

/** Starts an activity and answers what ends it. Throws when the system refuses. */
export type BeginActivity = () => () => void;

/**
 * One activity, held while `set` was last told so. It never throws: a call must go on without it.
 * Refused, it is asked for again at the next work, not at every event of this one.
 */
export class Activity {
  private on = false;
  private end: (() => void) | null = null;

  constructor(
    private readonly begin: BeginActivity | undefined,
    private readonly onError: (msg: string) => void,
  ) {}

  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    const end = this.end;
    this.end = null;
    try {
      if (on) this.end = this.begin?.() ?? null;
      else end?.();
    } catch (err) {
      this.onError(`App Nap: ${(err as Error).message}`);
    }
  }
}

/**
 * `NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical`. The first alone stops
 * the nap (CPU priority 4) but leaves the app below normal priority (28) once the screen is dark,
 * and on a busy Mac that still stopped the transcript. It has no say in when the Mac sleeps, which
 * stays the capture helper's while it records.
 */
const FULL_SPEED = 0xff00efffffn;

function openFoundation() {
  const { ptr, u64 } = FFIType;
  const cstr = (s: string) => Buffer.from(`${s}\0`);
  // Foundation, which a process without AppKit has not loaded, brings the Objective-C runtime.
  const lib = "/System/Library/Frameworks/Foundation.framework/Foundation";
  const c = dlopen(lib, {
    objc_getClass: { args: [ptr], returns: ptr },
    sel_registerName: { args: [ptr], returns: ptr },
    objc_retain: { args: [ptr], returns: ptr },
    objc_release: { args: [ptr], returns: FFIType.void },
  }).symbols;
  // One C function under each argument list it is called with.
  const send = dlopen(lib, { objc_msgSend: { args: [ptr, ptr, ptr], returns: ptr } }).symbols;
  const begin = dlopen(lib, { objc_msgSend: { args: [ptr, ptr, u64, ptr], returns: ptr } }).symbols;
  const sel = (s: string) => c.sel_registerName(cstr(s));
  const must = (p: Pointer | bigint | null, what: string): Pointer => {
    if (!p) throw new Error(`macOS gave no ${what}`);
    return p as Pointer;
  };
  const info = must(
    send.objc_msgSend(
      must(c.objc_getClass(cstr("NSProcessInfo")), "NSProcessInfo"),
      sel("processInfo"),
      null,
    ),
    "process info",
  );
  return {
    begin(reason: string): Pointer {
      const string = must(c.objc_getClass(cstr("NSString")), "NSString");
      const why = send.objc_msgSend(string, sel("stringWithUTF8String:"), cstr(reason));
      const token = begin.objc_msgSend(
        info,
        sel("beginActivityWithOptions:reason:"),
        FULL_SPEED,
        why,
      );
      // Handed over autoreleased: a token let go ends its activity.
      return must(c.objc_retain(must(token, "activity")), "activity");
    },
    end(token: Pointer): void {
      send.objc_msgSend(info, sel("endActivity:"), token);
      c.objc_release(token);
    },
  };
}

let foundation: ReturnType<typeof openFoundation> | undefined;

/** The system's activity, or undefined where no app is napped (Linux, Windows). */
export function systemActivity(platform: string = process.platform): BeginActivity | undefined {
  if (platform !== "darwin") return undefined;
  return () => {
    foundation ??= openFoundation();
    const { begin, end } = foundation;
    const token = begin("akou is transcribing a call");
    return () => end(token);
  };
}
