/**
 * The part of the ElectroBun 2.0.8 SDK akou uses, declared here so `tsc` checks the shell without
 * the Hutch devkit. ElectroBun 2 does not ship its SDK through npm: Hutch projects it into
 * `.hutch/devkit` when the app is built (`electrobun build`), and the npm `electrobun` package only
 * throws. These declarations follow the 2.0.8 API reference (BrowserWindow, BrowserView.defineRPC,
 * Electroview.defineRPC, Tray, ApplicationMenu, GlobalShortcut, Screen, Utils, the `before-quit`
 * and `reopen` events, ElectrobunConfig); the M0 build is what proves them against the real SDK.
 */

declare module "electrobun" {
  export interface ElectrobunConfig {
    app: {
      name: string;
      identifier: string;
      version: string;
      description?: string;
      urlSchemes?: string[];
    };
    build?: {
      mainProcess?: "cottontail" | "bun" | "zig" | "rust" | "go" | "odin";
      bun?: { entrypoint: string; external?: string[]; minify?: boolean };
      views?: Record<
        string,
        { entrypoint: string; format?: "esm" | "cjs" | "iife"; minify?: boolean }
      >;
      copy?: Record<string, string>;
      buildFolder?: string;
      artifactFolder?: string;
      watch?: string[];
      mac?: {
        codesign?: boolean;
        notarize?: boolean;
        createDmg?: boolean;
        bundleCEF?: boolean;
        defaultRenderer?: "native" | "cef";
        entitlements?: Record<string, boolean | string | string[]>;
        icons?: string;
      };
      win?: { bundleCEF?: boolean; defaultRenderer?: "native" | "cef"; icon?: string };
      linux?: { bundleCEF?: boolean; defaultRenderer?: "native" | "cef"; icon?: string };
    };
    runtime?: { exitOnLastWindowClosed?: boolean; [key: string]: unknown };
    scripts?: { preBuild?: string; postBuild?: string; postWrap?: string; postPackage?: string };
    release?: { baseUrl?: string; generatePatch?: boolean };
  }
}

declare module "electrobun/main" {
  type Requests<R> = {
    [K in keyof R]: R[K] extends { params: infer P; response: infer Q }
      ? (params: P, o?: { maxRequestTime?: number }) => Promise<Q>
      : never;
  };
  type Sends<M> = { [K in keyof M]: (payload: M[K]) => void };
  type Handlers<R> = {
    [K in keyof R]: R[K] extends { params: infer P; response: infer Q }
      ? (params: P) => Q | Promise<Q>
      : never;
  };
  type Receivers<M> = { [K in keyof M]: (payload: M[K]) => void };
  export interface Schema {
    bun: { requests: object; messages: object };
    webview: { requests: object; messages: object };
  }
  /** The main process's side: it answers `bun.requests` and sends `webview.messages`. */
  export interface DefinedRpc<S extends Schema> {
    send: Sends<S["webview"]["messages"]>;
    request: Requests<S["webview"]["requests"]>;
  }
  export const BrowserView: {
    defineRPC<S extends Schema>(o: {
      maxRequestTime?: number;
      handlers: {
        requests: Handlers<S["bun"]["requests"]>;
        messages: Receivers<S["bun"]["messages"]>;
      };
    }): DefinedRpc<S>;
  };
  export class BrowserWindow {
    constructor(o: {
      title?: string;
      url?: string | null;
      frame?: { x?: number; y?: number; width: number; height: number };
      rpc?: DefinedRpc<Schema>;
      hidden?: boolean;
      titleBarStyle?: "default" | "hidden" | "hiddenInset";
      transparent?: boolean;
      /** False: the window opens without taking the focus from the app in front. */
      activate?: boolean;
      /**
       * macOS window style bits over the SDK's defaults; `NonactivatingPanel` makes it an
       * `NSPanel` that a click never activates (the dictation pill, DC-O1).
       */
      styleMask?: { NonactivatingPanel?: boolean; Resizable?: boolean; Miniaturizable?: boolean };
      /** A script each page runs before its own. */
      preload?: string;
    });
    /** The window's page; undefined once closed. */
    readonly webview:
      | { executeJavascript(js: string): void; on(event: "dom-ready", fn: () => void): void }
      | undefined;
    readonly id: number;
    /** The native window: `NSWindow*` on macOS, the `HWND` on Windows; null once closed. */
    readonly ptr: import("bun:ffi").Pointer | null;
    show(): void;
    /** Shows the window without taking the focus. */
    showInactive(): void;
    hide(): void;
    focus(): void;
    close(): void;
    /** Minimize state; the SDK sends no event when it changes. */
    isMinimized(): boolean;
    unminimize(): void;
    setAlwaysOnTop(on: boolean): void;
    setVisibleOnAllWorkspaces(on: boolean): void;
    getFrame(): { x: number; y: number; width: number; height: number };
    /** Moves and sizes the window, in the same screen points as `getFrame` and `Screen`. */
    setFrame(x: number, y: number, width: number, height: number): void;
    /** Sizes the window, its top-left corner kept; each change runs the delegate's `windowDidResize`. */
    setSize(width: number, height: number): void;
    on(
      event: "close" | "will-close" | "focus" | "blur" | "move" | "resize",
      fn: (e: unknown) => void,
    ): void;
  }
  export interface Display {
    id: number;
    bounds: { x: number; y: number; width: number; height: number };
    workArea: { x: number; y: number; width: number; height: number };
    scaleFactor: number;
    isPrimary: boolean;
  }
  export const Screen: {
    getPrimaryDisplay(): Display;
    getAllDisplays(): Display[];
  };
  export type TrayItem =
    | { type: "normal"; label: string; action?: string; enabled?: boolean; checked?: boolean }
    | { type: "separator" };
  export class Tray {
    constructor(o: {
      title?: string;
      image?: string;
      template?: boolean;
      width?: number;
      height?: number;
    });
    setMenu(items: TrayItem[]): void;
    setTitle(title: string): void;
    setImage(image: string): void;
    on(event: "tray-clicked", fn: (e: unknown) => void): void;
    remove(): void;
  }
  /** A role (the OS implements it) or an action (`application-menu-clicked` carries it). */
  export type ApplicationMenuItem =
    | { type: "divider" | "separator" }
    | {
        type?: "normal";
        label?: string;
        role?: string;
        action?: string;
        accelerator?: string;
        enabled?: boolean;
        checked?: boolean;
        submenu?: ApplicationMenuItem[];
      };
  export const ApplicationMenu: {
    setApplicationMenu(menu: ApplicationMenuItem[]): void;
    on(name: "application-menu-clicked", fn: (e: unknown) => void): void;
  };
  export const GlobalShortcut: {
    register(accelerator: string, fn: () => void): boolean;
    unregister(accelerator: string): void;
    unregisterAll(): void;
    isRegistered(accelerator: string): boolean;
  };
  export const Utils: {
    quit(exitCode?: number): void;
    openExternal(url: string): boolean;
    /**
     * Since 2.0.8 macOS shows the banner while the app is in front unless `showWhenFocused` is
     * false; it returns the notification's id and throws on a title that is not a string.
     */
    showNotification(o: { title: string; body?: string; showWhenFocused?: boolean }): string;
    showMessageBox(o: {
      type?: "info" | "warning" | "error" | "question";
      title?: string;
      message?: string;
      detail?: string;
      buttons?: string[];
      defaultId?: number;
      cancelId?: number;
    }): Promise<{ response: number }>;
  };
  const Electrobun: {
    events: {
      on(event: "before-quit", fn: (e: { response?: { allow: boolean } }) => void): void;
      on(event: "reopen" | "open-url", fn: (e: { data?: unknown }) => void): void;
    };
  };
  export default Electrobun;
}

declare module "electrobun/view" {
  type Requests<R> = {
    [K in keyof R]: R[K] extends { params: infer P; response: infer Q }
      ? (params: P, o?: { maxRequestTime?: number }) => Promise<Q>
      : never;
  };
  type Sends<M> = { [K in keyof M]: (payload: M[K]) => void };
  type Receivers<M> = { [K in keyof M]: (payload: M[K]) => void };
  interface Schema {
    bun: { requests: object; messages: object };
    webview: { requests: object; messages: object };
  }
  /** The page's side: it calls `bun.requests` and receives `webview.messages`. */
  export interface ViewRpc<S extends Schema> {
    request: Requests<S["bun"]["requests"]>;
    send: Sends<S["bun"]["messages"]>;
  }
  export class Electroview<S extends Schema = Schema> {
    constructor(o: { rpc: ViewRpc<S> });
    static defineRPC<S extends Schema>(o: {
      maxRequestTime?: number;
      handlers: {
        requests: Record<string, never>;
        messages: Receivers<S["webview"]["messages"]>;
      };
    }): ViewRpc<S>;
  }
}
