//! `akou-dictate/1` (docs/ux/DICTATION.md section 9), the helper's side. The TypeScript side is
//! `src/main/dictation/protocol.ts`; the two must agree on every name below.
//!
//! - **stdout**: the same `AKP1` packets as `akou-capture/1`, channel 0 (mic) only, while a
//!   session runs. `capture_ns` is the host clock of the first sample (the file timeline under
//!   `--from-wav`); `file_seconds` is the position in the session's audio, 0 at its first sample.
//! - **stderr**: one JSON object per line, tagged by `type`. A `capture_ns` is a decimal string.
//! - **stdin**: one JSON object per line, tagged by `type`. Closing stdin means stop.
//!
//! Helper to app:
//!
//! | `type` | fields |
//! |---|---|
//! | `ready` | `protocol`, `version`, `backend`, `swallow_keys`, `grants: {mic, accessibility}` (`granted`, `denied`, `not-asked` on a macOS microphone never asked for, or `not-needed`). Said again, with `swallow_keys` true and Accessibility `granted`, when the macOS key tap comes up after the start because the grant was given while the helper ran, once no session or paste is in flight |
//! | `press` | `on`: `true` when the dictation key went down and the press may become a session, with `frame: {x, y, width, height}` of the window that has the keyboard then (screen points from the top left of the primary display) where the backend can read it, so the pill shows its dot on that display (DC-O1); `false` when the press was not a dictation after all (another key during a modifier-only hold, a rebind). A press that becomes a session says nothing more: `session.started` follows |
//! | `session.started` | `id`, `target: {app, pid, window, field}`, `capture_ns` (of the session's first sample), `draft: true` when the draft key started it (DC-S3), and `mic: {transport, why}` when a device backend chose the mic (DC-N5): `transport` `built-in`, `bluetooth` or `other`; `why` `pinned`, `built-in` (instead of a Bluetooth default), `default` or `fallback` |
//! | `hotkey` | `name` (`fixLast` or `pasteLast`), `target: {app, pid, window, field}` (what had the keyboard at the press): fix last or paste last was pressed, and no session started (DC-A5) |
//! | `level` | `rms` (linear, 0 to 1), 20 per second while a session runs or `meter` is on |
//! | `key` | `name`: `Escape`, `Enter` or `Shift+Enter` during a session and until its insert settles; the hotkey's name when it is pressed while a session is still transcribing; any key while `record_keys` is on |
//! | `grant.lost` | `name` |
//! | `session.ended` | `id`, `reason`: `release`, `tap`, `key` (Enter or Shift+Enter ended it), `cancel`, `silence`, `max`, `stop`; `samples`: how many samples the session's packets carried in all (16 kHz), so the app knows when it has read them all |
//! | `inserted` | `id`, `method` (`paste`, `type`, `clipboard`), `receipt_ms` (chord to the target's first read; 0 when nothing was pasted), and `reason` only when the helper chose clipboard-only for the user: `secure` (DC-N8) or `elevated` (a Windows admin window) |
//! | `insert.failed` | `id`, `reason`: `focus-changed`, `not-editable`, `field-unknown` (DC-N9: the app opens the draft box; an insert into an unknown field that was refused, or a macOS paste into one the target never read before it settled), `no-receipt` (an editable field's target never read in 8 s), `clipboard-changed` (another writer took the clipboard before the target read), `no-v-key`, `no-inserter`, or the backend's error |
//! | `edit` | `id`, `hunks: [{inserted, now, at}]`: each run of words the user changed in the field after the insert (`inserted` the words akou inserted there, `now` what the field holds there now, `at` the index of the hunk's first inserted word); empty when nothing changed (DC-L2) |
//! | `edit.unreadable` | `id`, `reason`: `unreadable` (the field could not be read), `lost` (the pasted text is gone or the field was cleared), `too-long`, `not-read` (a secure field, Secure Input, a terminal or no grant: nothing was read) |
//! | `secure_input` | `on`, `key_works` (the dictation key still reaches akou: a key alone, or a chord macOS holds as a registered hotkey, DC-A2) |
//! | `mic` | `open`: the stream opened or closed (the warm mic of DC-N4) |
//! | `rebound` / `rebind.failed` | `hotkey` / `hotkey`, `reason` (the answer to `rebind`, DC-A7) |
//! | `warn` | `code`, `msg` |
//! | `stopped` | `reason` |
//!
//! App to helper: `rebind {hotkey, activation, draft, fixLast, pasteLast}` (the last three empty
//! or absent when not bound), `insert {id, text,
//! method, send_key, target, restore, read_field, smart_spacing, trailing_space}` (`method`
//! `paste`, `type` or `clipboard`, default `paste`; `send_key` `Enter`, `Ctrl+Enter`, `Cmd+Enter`,
//! `Shift+Enter` or `none`, the default; `restore` is `dictation.restoreClipboard`, default true;
//! `read_field` is `dictation.readField` for this insert, default false, so an app that never
//! sends it never causes a read; `smart_spacing` reads the field before the insert and fits the
//! text to it (DC-S4), default false, and like `read_field` never reads where DC-L2 forbids it;
//! `trailing_space` ends the text with a space where the field was not read, default false; any
//! other value is refused), `settled {id}` (the session will not be inserted: empty, drafted or
//! cancelled while transcribing), `focus {target}`, `session.start`, `session.stop`,
//! `session.cancel` (the tray's and the CLI's door), `rebuild_mic {device, prefer_built_in}`
//! (`device` is `dictation.mic`, `default` when empty; `prefer_built_in` is
//! `dictation.preferBuiltInOverBluetooth`, default true), `warm {mode}`,
//! `record_keys {on}`, `pause_media {on}` (`dictation.muteMedia`, off until the app sends it:
//! sessions pause the players that are playing, DC-U8), `meter {on}` (the Dictation page's
//! meter, DC-U4 and DC-N3: the mic stays open and `level` comes with no session), `stop`.

use crate::json::Json;

pub const PROTOCOL: &str = "akou-dictate/1";

/// Where the text goes, as the session saw it at key-down (DC-N9).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Target {
    pub app: String,
    /// The app's name as people know it (`Slack`), empty where the OS gives none: what a per-app
    /// rule is called on the Dictation page (DC-U9). Never matched on, unlike `app`.
    pub name: String,
    pub pid: i64,
    pub window: String,
    /// `editable`, `not-editable`, `unknown` or `secure`.
    pub field: String,
}

impl Target {
    pub fn unknown() -> Target {
        Target {
            field: "unknown".into(),
            ..Target::default()
        }
    }

    fn json(&self) -> Json {
        Json::obj(vec![
            ("app", Json::str(&self.app)),
            ("name", Json::str(&self.name)),
            ("pid", Json::Int(self.pid)),
            ("window", Json::str(&self.window)),
            ("field", Json::str(&self.field)),
        ])
    }

    pub fn from_value(v: &Value) -> Result<Target, String> {
        let field = v.str_or("field", "unknown");
        if !matches!(
            field.as_str(),
            "editable" | "not-editable" | "unknown" | "secure"
        ) {
            return Err(format!("unknown field kind {field}"));
        }
        Ok(Target {
            app: v.str_or("app", ""),
            name: v.str_or("name", ""),
            pid: v.get("pid").and_then(Value::as_i64).unwrap_or(0),
            window: v.str_or("window", ""),
            field,
        })
    }
}

fn line(kind: &str, mut fields: Vec<(&'static str, Json)>) -> String {
    fields.insert(0, ("type", Json::str(kind)));
    Json::obj(fields).to_line()
}

pub fn ready(backend: &str, swallow_keys: bool, mic: &str, accessibility: &str) -> String {
    line(
        "ready",
        vec![
            ("protocol", Json::str(PROTOCOL)),
            ("version", Json::str(crate::protocol::VERSION)),
            ("backend", Json::str(backend)),
            ("swallow_keys", Json::Bool(swallow_keys)),
            (
                "grants",
                Json::obj(vec![
                    ("mic", Json::str(mic)),
                    ("accessibility", Json::str(accessibility)),
                ]),
            ),
        ],
    )
}

/// The frame of a window in screen points, from the top left of the primary display (DC-O1).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Frame {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

/// The dictation key went down (`on`), with the frame of the window that has the keyboard, or the
/// press was dropped before it became a session.
pub fn press(on: bool, frame: Option<&Frame>) -> String {
    let mut f = vec![("on", Json::Bool(on))];
    if let Some(r) = frame.filter(|r| on && r.width > 0 && r.height > 0) {
        f.push((
            "frame",
            Json::obj(vec![
                ("x", Json::Int(r.x)),
                ("y", Json::Int(r.y)),
                ("width", Json::Int(r.width)),
                ("height", Json::Int(r.height)),
            ]),
        ));
    }
    line("press", f)
}

/// `mic` is the device the audio comes from, when a device backend chose one (DC-N5); a file mic
/// has none and the field is left out.
pub fn session_started(
    id: &str,
    target: &Target,
    capture_ns: u64,
    draft: bool,
    mic: Option<&super::inputs::Choice>,
) -> String {
    let mut f = vec![
        ("id", Json::str(id)),
        ("target", target.json()),
        ("capture_ns", Json::Str(capture_ns.to_string())),
    ];
    if draft {
        f.push(("draft", Json::Bool(true)));
    }
    if let Some(m) = mic {
        f.push(("mic", m.json()));
    }
    line("session.started", f)
}

/// The session `id` latched (tapped on, a chord let go before `HOLD_MS`, or `session.start`), so
/// the app may end it after silence (DC-A3).
pub fn latched(id: &str) -> String {
    line("latched", vec![("id", Json::str(id))])
}

/// `samples`: how many the session's packets carried in all, at 16 kHz. They travel on stdout and
/// this line on stderr, so the count tells the app when it has read them all.
pub fn session_ended(id: &str, reason: &str, samples: u64) -> String {
    line(
        "session.ended",
        vec![
            ("id", Json::str(id)),
            ("reason", Json::str(reason)),
            ("samples", Json::Int(samples as i64)),
        ],
    )
}

pub fn level(rms: f64) -> String {
    line("level", vec![("rms", Json::Num(rms))])
}

pub fn key(name: &str) -> String {
    line("key", vec![("name", Json::str(name))])
}

/// Fix last or paste last was pressed, with what had the keyboard then (DC-A5).
pub fn hotkey(name: &str, target: &Target) -> String {
    line(
        "hotkey",
        vec![("name", Json::str(name)), ("target", target.json())],
    )
}

pub fn mic(open: bool) -> String {
    line("mic", vec![("open", Json::Bool(open))])
}

pub fn inserted(id: &str, method: &str, receipt_ms: u64, reason: Option<&str>) -> String {
    let mut f = vec![
        ("id", Json::str(id)),
        ("method", Json::str(method)),
        ("receipt_ms", Json::Int(receipt_ms as i64)),
    ];
    if let Some(r) = reason {
        f.push(("reason", Json::str(r)));
    }
    line("inserted", f)
}

/// The insert methods and send keys `insert` takes (DC-N6, DC-N7, DC-S2).
pub const METHODS: [&str; 3] = ["paste", "type", "clipboard"];
pub const SEND_KEYS: [&str; 5] = ["Enter", "Ctrl+Enter", "Cmd+Enter", "Shift+Enter", "none"];

pub fn insert_failed(id: &str, reason: &str) -> String {
    line(
        "insert.failed",
        vec![("id", Json::str(id)), ("reason", Json::str(reason))],
    )
}

pub fn rebound(hotkey: &str) -> String {
    line("rebound", vec![("hotkey", Json::str(hotkey))])
}

pub fn rebind_failed(hotkey: &str, reason: &str) -> String {
    line(
        "rebind.failed",
        vec![("hotkey", Json::str(hotkey)), ("reason", Json::str(reason))],
    )
}

/// A session waited for a microphone that did not open, or ended before it did (T4.39): the
/// pill says so. The session still starts if the device opens later.
pub fn mic_failed() -> String {
    line("mic.failed", vec![])
}

pub fn grant_lost(name: &str) -> String {
    line("grant.lost", vec![("name", Json::str(name))])
}

/// `key_works`: the dictation key still reaches akou while Secure Input is on, as a key alone
/// does and a chord macOS holds as a registered hotkey does (DC-A2).
pub fn secure_input(on: bool, key_works: bool) -> String {
    line(
        "secure_input",
        vec![("on", Json::Bool(on)), ("key_works", Json::Bool(key_works))],
    )
}

pub fn edit(id: &str, hunks: &[super::readback::Hunk]) -> String {
    let hunks = hunks
        .iter()
        .map(|h| {
            Json::obj(vec![
                ("inserted", Json::str(&h.inserted)),
                ("now", Json::str(&h.now)),
                ("at", Json::Int(h.at as i64)),
            ])
        })
        .collect();
    line(
        "edit",
        vec![("id", Json::str(id)), ("hunks", Json::Arr(hunks))],
    )
}

pub fn edit_unreadable(id: &str, reason: &str) -> String {
    line(
        "edit.unreadable",
        vec![("id", Json::str(id)), ("reason", Json::str(reason))],
    )
}

pub fn stopped(reason: &str) -> String {
    line("stopped", vec![("reason", Json::str(reason))])
}

pub use crate::protocol::warn;

// ---------------------------------------------------------------------------
// stdin commands

#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Rebind {
        hotkey: String,
        activation: Option<String>,
        /// The draft key, fix last and paste last (DC-S3, DC-A5); none when empty or absent.
        draft: Option<String>,
        fix_last: Option<String>,
        paste_last: Option<String>,
    },
    Insert {
        id: String,
        text: String,
        method: String,
        send_key: String,
        target: Option<Target>,
        restore: bool,
        read_field: bool,
        /// `dictation.smartSpacing` with `dictation.readField` (DC-S4).
        smart_spacing: bool,
        /// `dictation.trailingSpace` (DC-S4).
        trailing_space: bool,
    },
    Settled {
        id: String,
    },
    /// Enter came after insert `id` went out with no send key (DC-A4): press `send_key` after its
    /// receipt as if it had been asked for. Nothing for an insert no longer waiting.
    Send {
        id: String,
        send_key: String,
    },
    Focus {
        target: Target,
    },
    SessionStart,
    SessionStop,
    SessionCancel,
    RebuildMic {
        device: String,
        /// `dictation.preferBuiltInOverBluetooth`, default true (DC-N5).
        prefer_built_in: bool,
    },
    Warm {
        mode: String,
    },
    RecordKeys {
        on: bool,
    },
    /// `dictation.muteMedia` (DC-U8).
    PauseMedia {
        on: bool,
    },
    /// The Dictation page's meter (DC-U4, DC-N3).
    Meter {
        on: bool,
    },
    /// Ask macOS for the Accessibility grant with its own dialog, which also lists akou under
    /// Accessibility (DC-N3, T4.36). The app sends it at most once per install, and only while
    /// dictation is on and the grant is denied; nothing else here ever prompts.
    AskAccessibility,
    Stop,
}

/// An optional true-or-false field of a command, false when absent.
fn flag(v: &Value, key: &str) -> Result<bool, String> {
    match v.get(key) {
        None => Ok(false),
        Some(b) => b.as_bool().ok_or(format!("{key} must be true or false")),
    }
}

impl Command {
    pub fn parse(text: &str) -> Result<Command, String> {
        let v = Value::parse(text)?;
        let kind = v.get("type").and_then(Value::as_str).ok_or("no type")?;
        let need = |k: &str| {
            v.get(k)
                .and_then(Value::as_str)
                .map(String::from)
                .ok_or_else(|| format!("{kind} needs {k}"))
        };
        Ok(match kind {
            "rebind" => {
                let bound = |k: &str| {
                    v.get(k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                };
                Command::Rebind {
                    hotkey: need("hotkey")?,
                    activation: v
                        .get("activation")
                        .and_then(Value::as_str)
                        .map(String::from),
                    draft: bound("draft"),
                    fix_last: bound("fixLast"),
                    paste_last: bound("pasteLast"),
                }
            }
            "insert" => {
                let method = v.str_or("method", "paste");
                if !METHODS.contains(&method.as_str()) {
                    return Err(format!("insert method {method} is not one of {METHODS:?}"));
                }
                // The key pressed after the insert; anything else (Command+Q) never reaches a sink.
                let send_key = v.str_or("send_key", "none");
                if !SEND_KEYS.contains(&send_key.as_str()) {
                    return Err(format!("send_key {send_key} is not one of {SEND_KEYS:?}"));
                }
                Command::Insert {
                    id: need("id")?,
                    text: need("text")?,
                    method,
                    send_key,
                    target: v.get("target").map(Target::from_value).transpose()?,
                    restore: match v.get("restore") {
                        None => true,
                        Some(r) => r.as_bool().ok_or("restore must be true or false")?,
                    },
                    read_field: flag(&v, "read_field")?,
                    smart_spacing: flag(&v, "smart_spacing")?,
                    trailing_space: flag(&v, "trailing_space")?,
                }
            }
            "settled" => Command::Settled { id: need("id")? },
            "send" => {
                let send_key = need("send_key")?;
                if send_key == "none" || !SEND_KEYS.contains(&send_key.as_str()) {
                    return Err(format!("send needs a send_key of {SEND_KEYS:?} but none"));
                }
                Command::Send {
                    id: need("id")?,
                    send_key,
                }
            }
            "focus" => Command::Focus {
                target: Target::from_value(v.get("target").ok_or("focus needs target")?)?,
            },
            "session.start" => Command::SessionStart,
            "session.stop" => Command::SessionStop,
            "session.cancel" => Command::SessionCancel,
            "rebuild_mic" => Command::RebuildMic {
                device: v.str_or("device", "default"),
                prefer_built_in: match v.get("prefer_built_in") {
                    None => true,
                    Some(b) => b.as_bool().ok_or("prefer_built_in must be true or false")?,
                },
            },
            "warm" => Command::Warm {
                mode: need("mode")?,
            },
            "record_keys" => Command::RecordKeys {
                on: v
                    .get("on")
                    .and_then(Value::as_bool)
                    .ok_or("record_keys needs on")?,
            },
            "pause_media" => Command::PauseMedia {
                on: v
                    .get("on")
                    .and_then(Value::as_bool)
                    .ok_or("pause_media needs on")?,
            },
            "meter" => Command::Meter {
                on: v
                    .get("on")
                    .and_then(Value::as_bool)
                    .ok_or("meter needs on")?,
            },
            "ask_accessibility" => Command::AskAccessibility,
            "stop" => Command::Stop,
            other => return Err(format!("unknown command {other}")),
        })
    }
}

// ---------------------------------------------------------------------------
// A JSON reader for the commands. `crate::json` only writes; the commands are small objects from
// the app, so a recursive reader of the whole grammar is shorter than a dependency.

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(f) => f.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Value::Num(n) if n.fract() == 0.0 && n.abs() < 9.0e15 => Some(*n as i64),
            _ => None,
        }
    }
    fn str_or(&self, key: &str, default: &str) -> String {
        self.get(key)
            .and_then(Value::as_str)
            .unwrap_or(default)
            .to_string()
    }

    pub fn parse(text: &str) -> Result<Value, String> {
        let mut r = Reader {
            b: text.as_bytes(),
            i: 0,
        };
        let v = r.value(0)?;
        r.ws();
        if r.i != r.b.len() {
            return Err(format!("trailing bytes at {}", r.i));
        }
        Ok(v)
    }
}

struct Reader<'a> {
    b: &'a [u8],
    i: usize,
}

impl Reader<'_> {
    fn ws(&mut self) {
        while self.b.get(self.i).is_some_and(|c| c.is_ascii_whitespace()) {
            self.i += 1;
        }
    }

    fn eat(&mut self, c: u8) -> Result<(), String> {
        self.ws();
        if self.b.get(self.i) == Some(&c) {
            self.i += 1;
            Ok(())
        } else {
            Err(format!("expected {} at {}", c as char, self.i))
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, String> {
        if depth > 32 {
            return Err("nested too deep".into());
        }
        self.ws();
        match self.b.get(self.i).copied() {
            Some(b'{') => {
                self.i += 1;
                let mut fields = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(Value::Obj(fields));
                }
                loop {
                    self.ws();
                    let k = self.string()?;
                    self.eat(b':')?;
                    fields.push((k, self.value(depth + 1)?));
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            return Ok(Value::Obj(fields));
                        }
                        _ => return Err(format!("expected , or }} at {}", self.i)),
                    }
                }
            }
            Some(b'[') => {
                self.i += 1;
                let mut items = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(Value::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            return Ok(Value::Arr(items));
                        }
                        _ => return Err(format!("expected , or ] at {}", self.i)),
                    }
                }
            }
            Some(b'"') => Ok(Value::Str(self.string()?)),
            Some(b't') => self.word("true", Value::Bool(true)),
            Some(b'f') => self.word("false", Value::Bool(false)),
            Some(b'n') => self.word("null", Value::Null),
            Some(c) if c == b'-' || c.is_ascii_digit() => {
                let start = self.i;
                while self
                    .b
                    .get(self.i)
                    .is_some_and(|c| c.is_ascii_digit() || b"+-.eE".contains(c))
                {
                    self.i += 1;
                }
                let s = std::str::from_utf8(&self.b[start..self.i]).expect("ascii");
                s.parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .map(Value::Num)
                    .ok_or_else(|| format!("bad number {s}"))
            }
            _ => Err(format!("unexpected byte at {}", self.i)),
        }
    }

    fn word(&mut self, w: &str, v: Value) -> Result<Value, String> {
        if self.b[self.i..].starts_with(w.as_bytes()) {
            self.i += w.len();
            Ok(v)
        } else {
            Err(format!("bad literal at {}", self.i))
        }
    }

    fn hex4(&mut self) -> Result<u32, String> {
        let h = self
            .b
            .get(self.i..self.i + 4)
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u32::from_str_radix(h, 16).ok())
            .ok_or_else(|| format!("bad \\u escape at {}", self.i))?;
        self.i += 4;
        Ok(h)
    }

    fn string(&mut self) -> Result<String, String> {
        if self.b.get(self.i) != Some(&b'"') {
            return Err(format!("expected a string at {}", self.i));
        }
        self.i += 1;
        let mut out = Vec::new();
        loop {
            let c = *self.b.get(self.i).ok_or("unterminated string")?;
            self.i += 1;
            match c {
                b'"' => return String::from_utf8(out).map_err(|_| "string is not UTF-8".into()),
                b'\\' => {
                    let e = *self.b.get(self.i).ok_or("unterminated escape")?;
                    self.i += 1;
                    let ch = match e {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let hi = self.hex4()?;
                            let code = if (0xD800..0xDC00).contains(&hi)
                                && self.b[self.i..].starts_with(b"\\u")
                            {
                                self.i += 2;
                                let lo = self.hex4()?;
                                0x10000 + ((hi - 0xD800) << 10) + (lo.wrapping_sub(0xDC00) & 0x3FF)
                            } else {
                                hi
                            };
                            char::from_u32(code).unwrap_or('\u{FFFD}')
                        }
                        _ => return Err(format!("bad escape at {}", self.i)),
                    };
                    let mut buf = [0u8; 4];
                    out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                }
                c if c < 0x20 => return Err("control byte in a string".into()),
                c => out.push(c),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_command_of_the_table_parses() {
        let cases = [
            (
                r#"{"type":"rebind","hotkey":"RightShift","activation":"hold"}"#,
                Command::Rebind {
                    hotkey: "RightShift".into(),
                    activation: Some("hold".into()),
                    draft: None,
                    fix_last: None,
                    paste_last: None,
                },
            ),
            (
                r#"{"type":"rebind","hotkey":"RightCommand","draft":"RightOption","fixLast":"Shift+RightCommand","pasteLast":""}"#,
                Command::Rebind {
                    hotkey: "RightCommand".into(),
                    activation: None,
                    draft: Some("RightOption".into()),
                    fix_last: Some("Shift+RightCommand".into()),
                    paste_last: None,
                },
            ),
            (
                r#"{"type":"insert","id":"3","text":"héllo \"q\"\n😀","method":"paste","send_key":"Enter","target":{"app":"Slack","pid":42,"window":"w","field":"editable"}}"#,
                Command::Insert {
                    id: "3".into(),
                    text: "héllo \"q\"\n😀".into(),
                    method: "paste".into(),
                    send_key: "Enter".into(),
                    target: Some(Target {
                        app: "Slack".into(),
                        name: String::new(),
                        pid: 42,
                        window: "w".into(),
                        field: "editable".into(),
                    }),
                    restore: true,
                    read_field: false,
                    smart_spacing: false,
                    trailing_space: false,
                },
            ),
            (
                r#"{"type":"insert","id":"4","text":"x","restore":false,"read_field":true,"smart_spacing":true,"trailing_space":true}"#,
                Command::Insert {
                    id: "4".into(),
                    text: "x".into(),
                    method: "paste".into(),
                    send_key: "none".into(),
                    target: None,
                    restore: false,
                    read_field: true,
                    smart_spacing: true,
                    trailing_space: true,
                },
            ),
            (
                r#"{"type":"settled","id":"3"}"#,
                Command::Settled { id: "3".into() },
            ),
            (r#" {"type" : "session.start"} "#, Command::SessionStart),
            (r#"{"type":"session.stop"}"#, Command::SessionStop),
            (r#"{"type":"session.cancel"}"#, Command::SessionCancel),
            (
                r#"{"type":"rebuild_mic","device":"usb"}"#,
                Command::RebuildMic {
                    device: "usb".into(),
                    prefer_built_in: true,
                },
            ),
            (
                r#"{"type":"rebuild_mic","device":"","prefer_built_in":false}"#,
                Command::RebuildMic {
                    device: String::new(),
                    prefer_built_in: false,
                },
            ),
            (
                r#"{"type":"warm","mode":"always"}"#,
                Command::Warm {
                    mode: "always".into(),
                },
            ),
            (
                r#"{"type":"record_keys","on":true}"#,
                Command::RecordKeys { on: true },
            ),
            (
                r#"{"type":"pause_media","on":false}"#,
                Command::PauseMedia { on: false },
            ),
            (r#"{"type":"meter","on":true}"#, Command::Meter { on: true }),
            (r#"{"type":"ask_accessibility"}"#, Command::AskAccessibility),
            (r#"{"type":"stop","extra":[1,2.5,null,{}]}"#, Command::Stop),
        ];
        for (text, want) in cases {
            assert_eq!(Command::parse(text).as_ref(), Ok(&want), "{text}");
        }
        assert!(matches!(
            Command::parse(
                r#"{"type":"focus","target":{"app":"A","pid":1,"window":"","field":"secure"}}"#
            ),
            Ok(Command::Focus { .. })
        ));
    }

    #[test]
    fn malformed_commands_are_refused_not_guessed() {
        for bad in [
            "stop",
            r#"{"type":"dance"}"#,
            r#"{"type":"insert","id":"1"}"#,
            r#"{"type":"record_keys"}"#,
            r#"{"type":"pause_media"}"#,
            r#"{"type":"pause_media","on":"yes"}"#,
            r#"{"type":"meter"}"#,
            r#"{"type":"meter","on":1}"#,
            r#"{"type":"rebuild_mic","prefer_built_in":"yes"}"#,
            r#"{"type":"stop"} x"#,
            r#"{"type":"stop""#,
            r#"{"type":"focus","target":{"field":"password"}}"#,
            r#"{"type":"rebind","hotkey":"x\u00"}"#,
            r#"{"type":"insert","id":"1","text":"x","send_key":"Command+Q"}"#,
            r#"{"type":"insert","id":"1","text":"x","method":"drop"}"#,
            r#"{"type":"insert","id":"1","text":"x","restore":"no"}"#,
            r#"{"type":"insert","id":"1","text":"x","read_field":1}"#,
            r#"{"type":"insert","id":"1","text":"x","smart_spacing":"yes"}"#,
            r#"{"type":"insert","id":"1","text":"x","trailing_space":0}"#,
            "[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]",
        ] {
            assert!(Command::parse(bad).is_err(), "{bad}");
        }
    }

    /// Every message the helper writes parses back as the object it meant, through the same reader
    /// the commands use, so a field name typo on either side shows up here.
    #[test]
    fn helper_lines_round_trip_through_the_reader() {
        let t = Target {
            app: "Slack".into(),
            name: "Slack".into(),
            pid: 7,
            window: "w1".into(),
            field: "editable".into(),
        };
        let started = Value::parse(&session_started(
            "1",
            &t,
            123_456_789_012_345_678,
            false,
            None,
        ))
        .unwrap();
        assert_eq!(
            started.get("type").unwrap().as_str(),
            Some("session.started")
        );
        assert_eq!(
            started.get("capture_ns").unwrap().as_str(),
            Some("123456789012345678")
        );
        assert_eq!(
            Target::from_value(started.get("target").unwrap()).unwrap(),
            t
        );
        let r = Value::parse(&ready("simulate", true, "granted", "not-needed")).unwrap();
        assert_eq!(r.get("protocol").unwrap().as_str(), Some(PROTOCOL));
        assert_eq!(r.get("swallow_keys").unwrap().as_bool(), Some(true));
        assert_eq!(
            r.get("grants")
                .unwrap()
                .get("accessibility")
                .unwrap()
                .as_str(),
            Some("not-needed")
        );
        for (l, kind) in [
            (session_ended("1", "release", 28_000), "session.ended"),
            (level(0.25), "level"),
            (key("Shift+Enter"), "key"),
            (mic(true), "mic"),
            (inserted("1", "paste", 12, None), "inserted"),
            (inserted("1", "clipboard", 0, Some("secure")), "inserted"),
            (insert_failed("1", "focus-changed"), "insert.failed"),
            (rebound("RightShift"), "rebound"),
            (
                rebind_failed("LeftOption+RightOption", "x"),
                "rebind.failed",
            ),
            (stopped("stop"), "stopped"),
            (warn("usage", "m"), "warn"),
            (grant_lost("accessibility"), "grant.lost"),
            (secure_input(true, false), "secure_input"),
            (edit("1", &[]), "edit"),
            (edit_unreadable("1", "lost"), "edit.unreadable"),
        ] {
            let v = Value::parse(&l).unwrap();
            assert_eq!(v.get("type").unwrap().as_str(), Some(kind), "{l}");
        }
    }

    /// `edit` carries the hunks and nothing else: no field text, no unchanged words.
    #[test]
    fn edit_carries_its_hunks_as_objects() {
        let h = super::super::readback::Hunk {
            inserted: "cooper netties".into(),
            now: "Kubernetes \"k8s\"".into(),
            at: 2,
        };
        assert_eq!(
            edit("1", &[h]),
            r#"{"type":"edit","id":"1","hunks":[{"inserted":"cooper netties","now":"Kubernetes \"k8s\"","at":2}]}"#
        );
        let v = Value::parse(&edit("1", &[])).unwrap();
        assert_eq!(v.get("hunks"), Some(&Value::Arr(vec![])));
    }

    /// DC-O1: a frame goes out only with a press that is on and only when it has an area; a
    /// dropped press or a window the backend could not measure carries none.
    #[test]
    fn dc_o1_press_carries_a_frame_only_when_on_and_measured() {
        let r = Frame {
            x: 10,
            y: 20,
            width: 300,
            height: 200,
        };
        assert_eq!(
            press(true, Some(&r)),
            r#"{"type":"press","on":true,"frame":{"x":10,"y":20,"width":300,"height":200}}"#
        );
        assert_eq!(press(false, Some(&r)), r#"{"type":"press","on":false}"#);
        let flat = Frame { height: 0, ..r };
        assert_eq!(press(true, Some(&flat)), r#"{"type":"press","on":true}"#);
        assert_eq!(press(true, None), r#"{"type":"press","on":true}"#);
    }

    /// The lines both sides are held to, in `tests/fixtures/akou-dictate/`: every line this file
    /// writes is exactly the fixture's, and every command the app writes parses here. The Bun test
    /// `tests/dictation-protocol.test.ts` checks the same two files from the app's side, so a name
    /// changed on one side only fails one of the two.
    #[test]
    fn the_shared_fixture_lines_match_the_app() {
        let t = Target {
            app: "Slack".into(),
            name: "Slack".into(),
            pid: 7,
            window: "w1".into(),
            field: "editable".into(),
        };
        let mut written = vec![
            ready("simulate", true, "granted", "not-needed"),
            press(
                true,
                Some(&Frame {
                    x: -1440,
                    y: 120,
                    width: 900,
                    height: 700,
                }),
            ),
            press(false, None),
            session_started("1", &t, 123_456_789_012_345_678, false, None),
            latched("1"),
            session_started("2", &t, 123_456_789_012_345_678, true, None),
            level(0.25),
            key("Shift+Enter"),
            hotkey("fixLast", &t),
            mic(true),
        ];
        for reason in ["release", "tap", "key", "cancel", "silence", "max", "stop"] {
            written.push(session_ended("1", reason, 28_000));
        }
        written.extend([
            inserted("1", "paste", 12, None),
            insert_failed("1", "focus-changed"),
            edit(
                "1",
                &[super::super::readback::Hunk {
                    inserted: "cooper netties".into(),
                    now: "Kubernetes".into(),
                    at: 2,
                }],
            ),
            edit_unreadable("1", "not-read"),
            grant_lost("accessibility"),
            mic_failed(),
            secure_input(true, false),
            rebound("RightShift"),
            rebind_failed("LeftOption+RightOption", "x"),
            warn("usage", "m"),
            stopped("stop"),
        ]);
        let want: Vec<String> =
            include_str!("../../../../tests/fixtures/akou-dictate/helper-lines.jsonl")
                .lines()
                .map(|l| l.replace("@VERSION@", crate::protocol::VERSION))
                .collect();
        assert_eq!(written, want);

        let secure = Target {
            field: "secure".into(),
            ..t.clone()
        };
        let parsed: Vec<Command> =
            include_str!("../../../../tests/fixtures/akou-dictate/app-lines.jsonl")
                .lines()
                .map(|l| Command::parse(l).unwrap_or_else(|e| panic!("{l}: {e}")))
                .collect();
        assert_eq!(
            parsed,
            vec![
                Command::Rebind {
                    hotkey: "RightCommand".into(),
                    activation: Some("hold-or-toggle".into()),
                    draft: None,
                    fix_last: None,
                    paste_last: None,
                },
                Command::Insert {
                    id: "1".into(),
                    text: "hello".into(),
                    method: "paste".into(),
                    send_key: "none".into(),
                    target: Some(t),
                    restore: true,
                    read_field: true,
                    smart_spacing: false,
                    trailing_space: false,
                },
                Command::Settled { id: "1".into() },
                Command::Send {
                    id: "1".into(),
                    send_key: "Enter".into(),
                },
                Command::Focus { target: secure },
                Command::SessionStart,
                Command::SessionStop,
                Command::SessionCancel,
                Command::RebuildMic {
                    device: "default".into(),
                    prefer_built_in: true,
                },
                Command::Warm {
                    mode: "auto".into(),
                },
                Command::RecordKeys { on: true },
                Command::PauseMedia { on: true },
                Command::Meter { on: true },
                Command::AskAccessibility,
                Command::Stop,
            ]
        );
    }
}
