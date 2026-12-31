/**
 * Door parity, the one table (docs/TESTING.md TS-13, PRINCIPLES rule 3): every action akou offers,
 * and what each door calls it. `tests/contracts/parity.test.ts` reads the real doors (the CLI's
 * command registry, the API's route table, the tools the MCP server registers and the window's
 * source) and fails when a door named here lacks the action, when a door lacks it and the row
 * gives no reason, or when a door has an action no row maps. The window's RPC is checked method by
 * method against the API in `WINDOW_RPC` (PG-A1). CLI-31 renders this table into `docs/cli.md`.
 *
 * A door that has the action lists its names: CLI command names, API routes as `METHOD /path`,
 * MCP tool names, and for the window the source that performs it (a file under `src/` and a
 * piece of its code). A door that lacks it says why in `none`.
 */

export interface None {
  none: string;
}

/** Where the window performs an action: a file under `src/` and a fragment of its code. */
export interface WindowAt {
  file: string;
  has: string;
}

export interface Row {
  action: string;
  cli: readonly string[] | None;
  api: readonly string[] | None;
  mcp: readonly string[] | None;
  window: readonly WindowAt[] | None;
  /** Anything a reader of the table must know that the cells cannot say. */
  note?: string;
}

/**
 * A fragment of window code, written with `#{x}` where the code has `${x}`, so this table holds no
 * string that looks like an unfilled template.
 */
const js = (fragment: string): string => fragment.replaceAll("#{", "${");
const ui = (file: string, has: string): WindowAt => ({ file: `src/ui/${file}`, has: js(has) });
const app = (has: string): WindowAt => ui("app.ts", has);
const rpc = (method: string): WindowAt => ({
  file: "src/ui/window.ts",
  has: `rpc.request.${method}(`,
});

const CLI_ONLY = "touches only akou's own folders or the terminal (docs/ux/CLI.md section 14)";

export const PARITY: readonly Row[] = [
  {
    action: "Start recording",
    cli: ["start"],
    api: ["POST /calls"],
    mcp: ["akou_start"],
    window: [app('"POST", "/calls", {')],
  },
  {
    action: "Stop",
    cli: ["stop"],
    api: ["POST /calls/:id/stop"],
    mcp: ["akou_stop"],
    window: [app('this.control("stop"')],
  },
  {
    action: "Pause and resume",
    cli: ["pause", "resume"],
    api: ["POST /calls/:id/pause", "POST /calls/:id/resume"],
    mcp: ["akou_pause", "akou_resume"],
    window: [app('paused ? "resume" : "pause"')],
  },
  {
    action: "Mute and unmute",
    cli: ["mute", "unmute"],
    api: ["POST /calls/:id/mute", "POST /calls/:id/unmute"],
    mcp: ["akou_mute", "akou_unmute"],
    window: [app('muted ? "unmute" : "mute"')],
  },
  {
    action: "Restart",
    cli: ["restart"],
    api: ["POST /calls/:id/restart"],
    mcp: ["akou_restart"],
    window: [app('this.control("restart"')],
  },
  {
    action: "Status",
    cli: ["status"],
    api: ["GET /status"],
    mcp: ["akou_status"],
    window: [rpc("status")],
  },
  {
    action: "Read and follow the transcript",
    cli: ["tail", "show", "watch"],
    api: ["GET /calls/:id/transcript", "GET /calls/:id/events", "GET /calls/:id/stream"],
    mcp: ["akou_read", "akou_get_call"],
    window: [rpc("follow"), app("/transcript?format=export")],
  },
  {
    action: "Follow the event log as JSON lines",
    cli: ["events"],
    api: ["GET /calls/:id/events", "GET /calls/:id/stream"],
    mcp: { none: "an agent is pushed the events by the plugin monitor (PG-K3), which runs it" },
    window: { none: "the raw log is for programs; the window shows the call it describes" },
  },
  {
    action: "Wait for a stage after the call",
    cli: ["wait"],
    api: ["GET /calls/:id/events"],
    mcp: {
      none: "an agent follows GET /calls/{id}/events or akou_read; there is no akou_wait (PG-S5)",
    },
    window: { none: "the window shows each stage as it happens and never blocks on one" },
  },
  {
    action: "One call's record",
    cli: { none: "`show` prints the transcript; no command prints the record itself" },
    api: ["GET /calls/:id"],
    mcp: {
      none: "the tools read it internally (akou_vocab_propose, akou_enhanced_put); none returns it",
    },
    window: { none: "the window builds its view from the call list and the followed log" },
  },
  {
    action: "Context pack",
    cli: ["context"],
    api: ["POST /calls/:id/context"],
    mcp: ["akou_context"],
    window: [ui("ask.ts", '"Copy context for my agent"')],
  },
  {
    action: "Ask",
    cli: ["ask"],
    api: ["POST /calls/:id/ask"],
    mcp: ["akou_ask"],
    window: [rpc("ask")],
    note: "akou_ask is listed only when a provider can answer, and hidden from a harness client when that harness is the provider (src/main/mcp/server.ts askListed)",
  },
  {
    action: "Answer a question typed in the ask box, as the agent following the call",
    cli: ["answer"],
    api: ["POST /calls/:id/asks/:ask/answer"],
    mcp: ["akou_answer"],
    window: {
      none: "the window is where the user asks; the agent following the call answers, and the box shows it",
    },
    note: "the agent learns of the question from its `akou events -f --type ask --client NAME` watch, or from akou_status `live.unanswered`",
  },
  {
    action: "Start the harness before a question",
    cli: {
      none: "`akou ask` sends its question at once: there is no typing for the start to overlap",
    },
    api: ["POST /provider/warm"],
    mcp: {
      none: "an agent sends its question at once: there is no typing for the start to overlap",
    },
    window: [ui("ask.ts", '"/provider/warm"')],
    note: "the ask box sends it when it gets focus, while the user types and after an answer; the harness gets nothing until the question (#383)",
  },
  {
    action: "Ask presets",
    cli: ["presets", "ask"],
    api: ["GET /presets"],
    mcp: {
      none: "the presets are MCP prompts, not tools: prompts/list and prompts/get (PG-M7)",
    },
    window: [ui("ask.ts", "`/presets?call=#{encodeURIComponent(call)}`")],
    note: "`akou ask --preset NAME` asks one; the files live in the config folder's presets/ (PG-F2)",
  },
  {
    action: "Search one call",
    cli: ["search"],
    api: ["GET /calls/:id/search"],
    mcp: ["akou_search"],
    window: { none: "find in the call is designed in docs/ux/WINDOW.md and not built" },
  },
  {
    action: "Name, merge and unmerge speakers",
    cli: ["name"],
    api: [
      "POST /calls/:id/speakers",
      "POST /calls/:id/speakers/merge",
      "POST /calls/:id/speakers/unmerge",
    ],
    mcp: ["akou_name_speaker", "akou_merge_speakers", "akou_unmerge_speaker"],
    window: [
      app("`/calls/#{call}/speakers`"),
      app("`/calls/#{call}/speakers/merge`"),
      app("`/calls/#{call}/speakers/unmerge`"),
    ],
  },
  {
    action: "Clear a speaker's name",
    cli: ["name"],
    api: ["POST /calls/:id/speakers/unname"],
    mcp: {
      none: "clearing a name also forgets the voice it taught, so like teaching one it stays with the user at the CLI and the window; an agent corrects a name with akou_name_speaker",
    },
    window: [app("`/calls/#{call}/speakers/unname`")],
  },
  {
    action: "Voices: list the people akou recognises by voice",
    cli: ["voices"],
    api: ["GET /voices"],
    mcp: ["akou_voices_list"],
    window: [ui("voices-page.ts", '"GET", "/voices"')],
  },
  {
    action: "Voices: rename a person",
    cli: ["voices"],
    api: ["POST /voices/rename"],
    mcp: {
      none: "a rename changes who akou names by voice in every later call, so like teaching a voice it stays with the user at the CLI and the window; an agent may infer a name wrongly",
    },
    window: [ui("voices-page.ts", '"POST", "/voices/rename", { from, to }')],
  },
  {
    action: "Voices: forget a person, what one call taught, or everyone",
    cli: ["voices"],
    api: ["POST /voices/forget"],
    mcp: ["akou_voice_forget"],
    window: [ui("voices-page.ts", '"POST", "/voices/forget", body')],
  },
  {
    action: "Refuse a name found by voice",
    cli: ["voices"],
    api: ["POST /calls/:id/speakers/refuse"],
    mcp: ["akou_voice_refuse"],
    window: [app("`/calls/#{call}/speakers/refuse`, { spk }")],
    note: "Confirming a name found by voice is naming the speaker with that name (`name`, `akou_name_speaker`).",
  },
  {
    action: "Add and read notes",
    cli: ["note"],
    api: ["POST /calls/:id/notes", "GET /calls/:id/notes"],
    mcp: ["akou_add_note", "akou_get_notes"],
    window: [ui("notepad.ts", '"POST", `/calls/#{call}/notes`')],
  },
  {
    action: "Edit and delete a note",
    cli: ["note"],
    api: ["PATCH /calls/:id/notes/:nid", "DELETE /calls/:id/notes/:nid"],
    mcp: ["akou_edit_note", "akou_delete_note"],
    window: [
      ui("notepad.ts", '"PATCH", `/calls/#{call}/notes/'),
      ui("notepad.ts", '"DELETE", `/calls/#{call}/notes/#{id}`'),
    ],
  },
  {
    action: "Tick an action",
    cli: ["note"],
    api: ["PUT /calls/:id/notes/:nid/done"],
    mcp: ["akou_note_done"],
    window: [ui("notepad.ts", '"PUT", `/calls/#{call}/notes/#{id}/done`')],
  },
  {
    action: "Memory",
    cli: ["remember"],
    api: ["POST /calls/:id/remember", "DELETE /calls/:id/remember/:rid"],
    mcp: ["akou_remember", "akou_forget"],
    window: { none: "no row for it in docs/ux/WINDOW.md yet" },
  },
  {
    action: "Memo",
    cli: { none: "CLI-28 designs it" },
    api: ["GET /calls/:id/memo", "PUT /calls/:id/memo"],
    mcp: ["akou_memo_get", "akou_memo_put"],
    window: { none: "no memo pane is built" },
  },
  {
    action: "Vocabulary: add, propose, approve, reject, list",
    cli: ["vocab"],
    api: [
      "GET /vocab",
      "POST /vocab",
      "POST /vocab/approve",
      "POST /vocab/reject",
      "GET /calls/:id/vocab",
      "POST /calls/:id/vocab",
    ],
    mcp: [
      "akou_vocab_add",
      "akou_vocab_propose",
      "akou_vocab_approve",
      "akou_vocab_reject",
      "akou_vocab_list",
    ],
    window: [
      ui("review.ts", "`/calls/#{call}/vocab`"),
      ui("review.ts", "`/vocab/#{action}`"),
      ui("dictation-dictionary.ts", '"POST", "/vocab"'),
    ],
  },
  {
    action:
      "Fix a line or a word once: the whole call reads it, a term is learned, a rewording noted",
    cli: ["vocab"],
    api: ["POST /calls/:id/fix", "POST /calls/:id/fix/undo", "POST /calls/:id/fix/forget"],
    mcp: ["akou_vocab_add"],
    window: [
      app("`/calls/#{call}/fix`"),
      app("`/calls/#{call}/fix/undo`"),
      app("`/calls/#{call}/fix/forget`"),
    ],
    note: "Undo and Forget are the window's: the CLI and MCP take a word back with `vocab remove` and the notes tools.",
  },
  {
    action: "Words fixed while dictating: review, accept, reject (DC-L5)",
    cli: ["vocab"],
    api: ["GET /vocab", "POST /vocab/approve", "POST /vocab/reject"],
    mcp: ["akou_vocab_list"],
    window: [
      ui("dictation-review.ts", '"GET", "/vocab?dictation=true"'),
      ui("dictation-review.ts", '"POST", `/vocab/#{action}`'),
    ],
    note: "`dictation` on each: the list's second source is the dictation log. MCP lists them and answers none, since it reads dictation history only (DICTATION.md DC-G5).",
  },
  {
    action: "Vocabulary: remove a word",
    cli: ["vocab"],
    api: ["DELETE /vocab/:term", "DELETE /calls/:id/vocab/:vid", "POST /vocab/restore"],
    mcp: { none: "no tool yet, and no design item names one" },
    window: [
      ui("dictation-dictionary.ts", '"DELETE", `/vocab/#{encodeURIComponent(term)}`'),
      ui("dictation-dictionary.ts", '"POST", "/vocab/restore"'),
    ],
    note: "`POST /vocab/restore` is the window's Undo of a remove (VOC-UNDO1): it puts back the entry `DELETE /vocab/:term` answered with.",
  },
  {
    action: "Vocabulary: suggest and check",
    cli: ["vocab"],
    api: ["POST /vocab/suggest", "POST /vocab/check"],
    mcp: ["akou_vocab_suggest", "akou_vocab_check"],
    window: {
      none: "the window reviews proposed words; suggestions come from an agent or the CLI",
    },
  },
  {
    action: "Vocabulary pass over a finished call",
    cli: ["vocab"],
    api: ["POST /calls/:id/vocab/pass"],
    mcp: { none: "no tool yet, and no design item names one" },
    window: {
      none: "the window fixes a word on its line; the pass is left to the CLI and scripts",
    },
  },
  {
    action: "Import a vocabulary file",
    cli: ["vocab"],
    api: ["POST /vocab/import"],
    mcp: { none: "no tool yet, and no design item names one" },
    window: { none: "no control yet, and no design item names one" },
  },
  {
    action: "Enhance",
    cli: ["enhance"],
    api: ["POST /calls/:id/enhance", "GET /calls/:id/enhanced"],
    mcp: ["akou_enhance"],
    window: {
      none: "hidden from the window on purpose; notes already written stay in the export and GET /calls/:id/enhanced",
    },
  },
  {
    action: "Agent-written notes",
    cli: { none: "CLI-28 designs it" },
    api: ["GET /calls/:id/enhance/context", "PUT /calls/:id/enhanced"],
    mcp: ["akou_enhance_context", "akou_enhanced_put"],
    window: {
      none: "an agent writes them; the export carries them, the window does not show them",
    },
  },
  {
    action: "Final pass",
    cli: ["finalize"],
    api: ["POST /calls/:id/finalize"],
    mcp: ["akou_finalize"],
    window: { none: "no run-again control yet (docs/ux/WINDOW.md)" },
  },
  {
    action: "Export",
    cli: ["export"],
    api: ["POST /calls/:id/export"],
    mcp: ["akou_export"],
    window: {
      none: "the hand-off runs by itself after every call; the window has no export control",
    },
  },
  {
    action: "Run the hooks again",
    cli: ["hooks"],
    api: ["POST /calls/:id/hooks"],
    mcp: { none: "no tool yet, and no design item names one" },
    window: { none: "no control yet, and no design item names one" },
  },
  {
    action: "List calls",
    cli: ["calls"],
    api: ["GET /calls"],
    mcp: ["akou_list_calls"],
    window: [app('"/calls?limit=200"')],
  },
  {
    action: "Rename a call",
    cli: ["calls"],
    api: ["PATCH /calls/:id"],
    mcp: ["akou_rename_call"],
    window: [app('"PATCH", `/calls/#{encodeURIComponent(id)}`')],
  },
  {
    action: "Trash and restore a call",
    cli: { none: "missing: CLI-26 adds calls delete and calls restore" },
    api: ["DELETE /calls/:id", "POST /calls/:id/restore"],
    mcp: { none: "missing: PG-M4 names move, delete and restore (CLI.md doors table)" },
    window: [
      app('"DELETE", `/calls/#{encodeURIComponent(id)}`'),
      app('"POST", `/calls/#{encodeURIComponent(id)}/restore`'),
    ],
    note: "Moving a call to another workspace is `PATCH /calls/:id {workspace}`, the rename row's route (`akou calls move CALL -w WS` on the CLI).",
  },
  {
    action: "Empty the trash: delete trashed calls for good, now",
    cli: ["calls"],
    api: ["GET /trash", "DELETE /trash"],
    mcp: {
      none: "deleting calls for good is the user's, behind a confirmation; PG-M4 names no tool for it",
    },
    window: [app('"GET", "/trash"'), app('"DELETE", `/trash?upTo=#{upTo}`')],
    note: "`akou calls empty-trash` asks on a terminal and needs `--yes` elsewhere; the window asks first, naming how many calls go (W13.3).",
  },
  {
    action: "Change who spoke one line",
    cli: { none: "missing: CLI-29 adds edit SEG --speaker" },
    api: ["PATCH /calls/:id/segments/:sid"],
    mcp: { none: "no tool yet, and no design item names one" },
    window: { none: "missing: W4.10 adds the speaker picker on a line" },
  },
  {
    action: "List and add workspaces",
    cli: ["workspaces", "workspace"],
    api: ["GET /workspaces", "POST /workspaces"],
    mcp: {
      none: "not one call's: akou_start names the workspace and makes its folder, and akou_list_calls shows each call's",
    },
    window: [
      ui("workspaces.ts", '"GET", "/workspaces"'),
      ui("workspaces.ts", '"POST", "/workspaces"'),
    ],
  },
  {
    action: "Share a live link",
    cli: ["share"],
    api: ["GET /share", "POST /share", "DELETE /share"],
    mcp: ["akou_share_on", "akou_share_off", "akou_share_status"],
    window: [app('"POST", "/share"'), app('"DELETE", "/share"')],
  },
  {
    action: "Templates",
    cli: ["templates"],
    api: ["GET /templates", "GET /templates/:name"],
    mcp: ["akou_template_list", "akou_template_get"],
    window: {
      none: "the window always uses the automatic choice and has no Enhanced tab; scripts pick one through the API or --template",
    },
  },
  {
    action: "Settings",
    cli: ["config"],
    api: ["GET /config", "PATCH /config"],
    mcp: ["akou_config_get"],
    window: [
      ui("settings-page.ts", '"GET", "/config"'),
      ui("settings-page.ts", '"PATCH", "/config"'),
    ],
    note: "MCP only reads: writes stay off MCP on purpose, so an agent never switches the provider or the share bind (PROGRAMMABILITY.md section 1). For the same reason akou_share_on takes no bind.",
  },
  {
    action: "Speech models",
    cli: ["models"],
    api: [
      "GET /models",
      "POST /models/pull",
      "POST /models/cancel",
      "DELETE /models/:id",
      "POST /models/import",
    ],
    mcp: {
      none: "no tool: the Models page and `akou models` own downloads and deletes; akou_status reports the models in use",
    },
    window: [
      ui("models-card.ts", '"POST", "/models/pull"'),
      ui("models-page.ts", '"DELETE",'),
      ui("models-page.ts", '"POST", "/models/cancel"'),
      ui("models-page.ts", '"GET", "/models"'),
      ui("live-picker.ts", '"POST", "/models/import"'),
    ],
  },
  {
    action:
      "Choose the live transcript's model (asr.live) and its second pass (asr.review.*), and see what a call runs",
    cli: ["config", "start", "models", "status"],
    api: ["PATCH /config", "POST /calls", "GET /models", "GET /status"],
    mcp: ["akou_status"],
    window: [
      ui("models-page.ts", 'this.patch("asr.live"'),
      ui("models-page.ts", 'this.patch("asr.review.model"'),
      ui("live-picker.ts", "await this.save(KEY[slot], id)"),
      ui("live-picker.ts", 'this.save("asr.review.everySeconds", s)'),
      app("...(live ?? {})"),
      app("liveChip(running)"),
    ],
    note: "MCP only reads it (akou_status names the live call's model and second pass): the choice is the user's, from the window, `akou config set asr.live` or `asr.review.model`, `akou start --live --review --review-every`, `PATCH /config` or `POST /calls {live, review, reviewEvery}`",
  },
  {
    action: "Open the window",
    cli: ["open"],
    api: ["POST /window"],
    mcp: ["akou_open_window"],
    window: { none: "it is the window" },
  },
  {
    action: "Play the audio",
    cli: { none: "playback happens in the window" },
    api: ["GET /calls/:id/audio/:part"],
    mcp: { none: "playback happens in the window" },
    window: [rpc("audio")],
  },
  {
    action: "Quit",
    cli: ["quit"],
    api: ["POST /quit"],
    mcp: { none: "left out on purpose (PG-M4 exclusions)" },
    window: [
      { file: "src/main/window/shell.ts", has: 'label: "Quit akou", action: "quit"' },
      // With no tray (GNOME), the page has it too (DK-T6).
      { file: "src/ui/settings-page.ts", has: 'link("settings-quit", "Quit akou"' },
      { file: "src/ui/app.ts", has: '"POST", "/quit"' },
    ],
  },
  {
    action: "Import from hark-viewer",
    cli: ["import"],
    api: ["POST /import/hark-viewer"],
    mcp: { none: "left out on purpose (PG-M4 exclusions)" },
    window: { none: "a one-time migration; the CLI is enough" },
  },
  {
    action: "Devices and apps",
    cli: ["devices", "apps"],
    api: ["GET /devices", "GET /apps"],
    mcp: ["akou_devices"],
    // The Dictation page's microphone picker, the Settings page's One app call audio, and the
    // Record row's Call menu (W3.3).
    window: [
      ui("dictation-mic.ts", '"GET", "/devices"'),
      ui("settings-page.ts", '"GET", "/apps"'),
      ui("call-picker.ts", '"/apps"'),
    ],
  },
  {
    action: "Update the CLI",
    cli: ["self-update"],
    api: { none: "the CLI replaces its own binary; not built yet" },
    mcp: { none: CLI_ONLY },
    window: { none: "the app's update notice is DK-U1" },
  },
  {
    action: "What this akou is and can do",
    cli: { none: "a program reads it before it offers presets; the CLI already knows its akou" },
    api: ["GET /server", "GET /openapi.json"],
    mcp: { none: "the MCP server talks to the akou it was installed with" },
    window: { none: "the window is the app itself" },
  },
  {
    action: "Transcribe a file as a job (server mode)",
    cli: ["transcribe", "jobs"],
    api: [
      "POST /jobs",
      "GET /jobs",
      "GET /jobs/:id",
      "GET /jobs/:id/result",
      "DELETE /jobs/:id",
      "GET /events",
      "POST /audio/transcriptions",
    ],
    // SI-7: an agent with a shell uploads a file on its machine; Executor uses the OpenAPI file.
    mcp: ["akou_transcribe", "akou_job_get", "akou_jobs_list", "akou_job_delete"],
    // The Jobs page of server mode's web UI (SERVER.md SV-U4).
    window: [
      ui("server-jobs.ts", '"GET", `/jobs?#{q}`'),
      ui("server-jobs.ts", '"DELETE", `/jobs/#{encodeURIComponent(id)}`'),
    ],
  },
  {
    action: "Translate a file into English (server mode)",
    cli: { none: "a program asks for it: `task=translate` on POST /jobs, or OpenAI's endpoint" },
    api: ["POST /audio/translations"],
    mcp: { none: "akou_transcribe takes `task: translate`, the same job through POST /jobs" },
    window: { none: "the Jobs page lists translate jobs as any other job" },
  },
  {
    action: "Transcribe for Bazarr (server mode, SV-C3)",
    cli: { none: "Bazarr calls akou's endpoint itself; `akou transcribe` already takes a file" },
    api: ["POST /asr", "POST /detect-language"],
    mcp: { none: "an agent transcribes through the job tools; this door speaks Bazarr's dialect" },
    window: { none: "Bazarr is the window: it saves the subtitle next to the video" },
  },
  {
    action: "Name or rename a job (server mode)",
    cli: {
      none: "a program names the jobs it submits, at submit or with PATCH; `akou jobs list` shows the name",
    },
    api: ["PATCH /jobs/:id"],
    mcp: {
      none: "an agent reads its jobs by id; SI-7 names no rename tool, and a title is for the Jobs page",
    },
    // SERVER.md SV-J10: the Jobs page shows the name and searches it; the program names the job.
    window: {
      none: "the Jobs page shows each job's name and finds jobs by it; the program that submitted a job names it",
    },
  },
  {
    action: "Download a kept recording (server mode)",
    cli: { none: "the client that recorded keeps its own copy until the server keeps one" },
    api: ["GET /jobs/:id/audio"],
    mcp: { none: "an agent reads a job's text; the audio is for the client that recorded it" },
    window: { none: "the Jobs page lists jobs; the recording plays in the client that made it" },
  },
  {
    action: "Live words while a client records (server mode)",
    cli: {
      none: "a WebSocket for a client that records, such as a phone; `scripts/live-client.ts` is its test client",
    },
    api: ["GET /live"],
    mcp: { none: "a tool call cannot hold a socket open while audio streams" },
    window: {
      none: "server mode's web UI records nothing; the desktop app's live words are its own",
    },
  },
  {
    action: "Run the server in the foreground (server mode)",
    cli: ["serve"],
    api: { none: "it starts the API, so the API cannot start it" },
    mcp: { none: "an agent does not start a server; the image or a service manager runs it" },
    window: { none: "server mode has no window" },
  },
  {
    action: "Which key is calling",
    cli: { none: "the CLI on the box uses the app's own token, which is admin" },
    api: ["GET /keys/me"],
    mcp: { none: "the MCP server uses the app's own token, which is admin" },
    window: { none: "the window is the user's own, in process" },
  },
  {
    action: "API keys (server mode)",
    cli: ["keys"],
    api: ["GET /keys", "POST /keys", "DELETE /keys/:id"],
    mcp: { none: "made by the operator, on the box or on the Keys page, not by an agent (SV-K2)" },
    // The Keys page of server mode's web UI (SERVER.md SV-U3, over SV-K7).
    window: [
      ui("server-keys.ts", '"POST", "/keys"'),
      ui("server-keys.ts", '"DELETE", `/keys/#{encodeURIComponent(id)}`'),
    ],
  },
  {
    action: "Change a key's callback hosts (server mode)",
    cli: ["keys"],
    api: ["PATCH /keys/:id"],
    mcp: { none: "made by the operator, on the box, not by an agent (SV-K2)" },
    window: {
      none: "the Keys page creates and revokes; changing hosts is the CLI's and the API's (SV-K7)",
    },
  },
  {
    action: "Transcribe a clip through the dictation path",
    cli: ["dictate"],
    api: ["POST /dictations"],
    mcp: {
      none: "MCP reads dictation history only; no tool feeds audio in (DICTATION.md DC-G5)",
    },
    window: {
      none: "the window dictates with the key into the app under the cursor, not from a file",
    },
  },
  {
    action: "Dictation history",
    cli: ["dictations"],
    api: ["GET /dictations", "GET /dictations/:id"],
    mcp: ["akou_dictation_list", "akou_dictation_get"],
    window: [ui("dictation-history.ts", '"GET", `/dictations?#{params}`')],
  },
  {
    action: "Retry a dictation with another engine",
    cli: ["dictations"],
    api: ["POST /dictations/:id/retry"],
    mcp: {
      none: "MCP reads dictation history only; a retry runs an engine on the user's audio (DICTATION.md DC-G5)",
    },
    window: [ui("dictation-history.ts", "`/dictations/#{encodeURIComponent(id)}/retry`")],
  },
  {
    action: "Open a dictation in the draft box",
    cli: {
      none: "the draft box is a window the user reads and presses Enter in; a script reads the text with akou dictations show",
    },
    api: ["POST /dictations/:id/insert"],
    mcp: {
      none: "an agent never inserts text: it would land in whatever app the user is looking at (DICTATION.md DC-G5)",
    },
    window: [ui("dictation-history.ts", "`/dictations/#{encodeURIComponent(id)}/insert`")],
  },
  {
    action: "A dictation's audio",
    cli: {
      none: "the audio is for Retry and the page; a script reads GET /v1/dictations/{id}/audio",
    },
    api: ["GET /dictations/:id/audio"],
    mcp: { none: "MCP reads dictation history only, as text (DICTATION.md DC-G5)" },
    window: { none: "the History page has no player; Retry decodes the audio in the app" },
  },
  {
    action: "Delete dictations",
    cli: ["dictations"],
    api: ["DELETE /dictations/:id", "DELETE /dictations"],
    mcp: {
      none: "MCP reads dictation history only; deleting it is the user's (DICTATION.md DC-G5)",
    },
    window: [
      ui("dictation-history.ts", '"DELETE", `/dictations/#{encodeURIComponent(id)}`'),
      ui("dictation-page.ts", '"DELETE", "/dictations"'),
    ],
  },
  {
    action: "Start, stop and cancel a dictation",
    cli: ["dictate"],
    api: ["POST /dictation/start", "POST /dictation/stop", "POST /dictation/cancel"],
    mcp: {
      none: "an agent never starts a dictation: its text is typed into whatever app the user is looking at (DICTATION.md DC-G5)",
    },
    // The tray's Start and Stop (DC-O4); the key itself is the helper's.
    window: [{ file: "src/main/window/shell.ts", has: 'action: "dictate"' }],
  },
  {
    action: "Dictation status",
    cli: {
      none: "the tray and the Dictation page show it; `akou dictate toggle` reads it to pick start or stop",
    },
    api: ["GET /dictation"],
    mcp: { none: "MCP reads dictation history only (DICTATION.md DC-G5)" },
    window: [ui("dictation-page.ts", '"GET", "/dictation"')],
  },
  {
    action: "Follow dictation events",
    cli: {
      none: "a script reads `akou dictations list --json`; a live stream is for the page and the pill",
    },
    api: ["GET /dictation/stream"],
    mcp: { none: "MCP reads dictation history only (DICTATION.md DC-G5)" },
    window: {
      none: "the pill gets the session over the window's RPC; the stream serves the browser page",
    },
  },
  {
    action: "Test the remote dictation engine",
    cli: ["dictate"],
    api: ["GET /dictation/remote-test"],
    mcp: {
      none: "the remote's key and URL are the user's settings, which no tool touches (DC-G5)",
    },
    window: [ui("dictation-remote.ts", '"GET", "/dictation/remote-test"')],
  },
  {
    action: "The cloud engine's standing and its Test",
    cli: {
      none: "the Settings card's check; a job or a dictation naming the cloud prints the same refusal",
    },
    api: ["GET /cloud", "POST /cloud/test"],
    mcp: {
      none: "the cloud's route, key and sign-in are the user's settings, which no tool touches (DC-G5)",
    },
    window: [ui("cloud-card.ts", '"GET", "/cloud"'), ui("cloud-card.ts", '"POST", "/cloud/test"')],
  },
  {
    action: "The admin password (server mode)",
    cli: ["admin"],
    api: { none: "set on the box that runs akou, in its config file (SERVER.md SV-U1)" },
    mcp: { none: "set on the box that runs akou, not by an agent (SV-U1)" },
    window: { none: "set on the box that runs akou, in its config file (SERVER.md SV-U1)" },
  },
  {
    action: "Token, skill, doctor and the MCP server",
    cli: ["token", "skill", "doctor", "mcp"],
    api: { none: CLI_ONLY },
    mcp: { none: CLI_ONLY },
    window: { none: CLI_ONLY },
  },
];

/**
 * The window's RPC, method by method (PG-A1): the API routes that do the same thing, or why none
 * does. The window's bridge is not a second, richer API: every method that acts on a call or the
 * app has a route. The methods are read from the `AkouRpc` type in `src/ui/protocol.ts`, so a new
 * one with no entry here fails the test.
 */
export const WINDOW_RPC: Readonly<Record<string, readonly string[] | None>> = {
  api: { none: "it is the API itself: the page sends any route through it, in process" },
  follow: ["GET /calls/:id/stream", "GET /calls/:id/events"],
  unfollow: { none: "an HTTP client ends a follow by closing the stream it opened" },
  seen: { none: "an HTTP client's connection says by itself whether the last update was taken" },
  ask: ["POST /calls/:id/ask"],
  cancelAsk: { none: "an HTTP client cancels an ask by closing its request" },
  audio: ["GET /calls/:id/audio/:part"],
  status: ["GET /status"],
  openSettingsPane: {
    none: "opens the OS's own privacy or settings pane on this screen; GET and PATCH /config are the settings themselves",
  },
  openExternal: {
    none: "opens an https:// link in the OS browser from the desktop webview where target=_blank does not open; a browser follows the anchor directly",
  },
  answerQuit: ["POST /quit"],
  recordDictationKeys: {
    none: "listens to the keys the user presses while the key field is open; the key itself is a setting, PATCH /config",
  },
  watchDictationMic: {
    none: "a level meter while the dictation setup is on screen; nothing to act on",
  },
  viewport: {
    none: "the page's size, so the shell can re-fit a webview ElectroBun left behind; nothing to act on",
  },
};

/**
 * The request methods of the window's RPC (`AkouRpc.bun.requests` in `src/ui/protocol.ts`), read
 * from the type's source: the member names one level inside `requests: {`.
 */
export function rpcMethods(protocolSource: string): string[] {
  const at = protocolSource.indexOf("export interface AkouRpc {");
  if (at < 0) return [];
  const lines = protocolSource.slice(at).split("\n");
  const start = lines.findIndex((l) => /^\s*requests: \{\s*$/.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  let depth = 1;
  for (const line of lines.slice(start + 1)) {
    const t = line.trim();
    if (t.startsWith("*") || t.startsWith("/*") || t.startsWith("//")) continue;
    const m = /^(\w+)\s*:/.exec(t);
    if (depth === 1 && m) out.push(m[1] as string);
    depth += (t.match(/\{/g) ?? []).length - (t.match(/\}/g) ?? []).length;
    if (depth <= 0) break;
  }
  return out;
}

/** What each door offers today, read from the code. */
export interface Doors {
  cli: ReadonlySet<string>;
  api: ReadonlySet<string>;
  mcp: ReadonlySet<string>;
  /** The request methods of the window's RPC (`rpcMethods`). */
  rpc: ReadonlySet<string>;
  /** The source of a file under the repository, or null when it does not exist. */
  source(file: string): string | null;
}

const isNone = (c: unknown): c is None =>
  typeof c === "object" && c !== null && !Array.isArray(c) && "none" in c;

/** Every way the tables and the doors disagree; empty when they match. */
export function parityProblems(
  table: readonly Row[],
  doors: Doors,
  rpcTable: Readonly<Record<string, readonly string[] | None>> = WINDOW_RPC,
): string[] {
  const out: string[] = [];
  for (const method of doors.rpc) {
    const cell = rpcTable[method];
    if (cell === undefined)
      out.push(`the window's RPC has ${method}, which neither names a route nor says why none`);
    else if (isNone(cell)) {
      if (cell.none.trim().length < 10)
        out.push(`the window's RPC ${method} has no route and gives no reason`);
    } else {
      if (cell.length === 0) out.push(`the window's RPC ${method} names no route`);
      for (const route of cell)
        if (!doors.api.has(route))
          out.push(`the window's RPC ${method}: the api door has no ${route}`);
    }
  }
  for (const method of Object.keys(rpcTable))
    if (!doors.rpc.has(method)) out.push(`the window's RPC has no ${method} any more`);
  const mapped = { cli: new Set<string>(), api: new Set<string>(), mcp: new Set<string>() };
  for (const row of table) {
    for (const door of ["cli", "api", "mcp"] as const) {
      const cell = row[door];
      if (isNone(cell)) {
        if (cell.none.trim().length < 10)
          out.push(`${row.action}: the ${door} door lacks it and gives no reason`);
        continue;
      }
      if (cell.length === 0)
        out.push(`${row.action}: the ${door} cell is empty; name it or give a reason`);
      for (const name of cell) {
        mapped[door].add(name);
        if (!doors[door].has(name)) out.push(`${row.action}: the ${door} door has no ${name}`);
      }
    }
    const w = row.window;
    if (isNone(w)) {
      if (w.none.trim().length < 10)
        out.push(`${row.action}: the window lacks it and gives no reason`);
    } else {
      if (w.length === 0)
        out.push(`${row.action}: the window cell is empty; name it or give a reason`);
      for (const at of w) {
        const src = doors.source(at.file);
        if (src === null) out.push(`${row.action}: the window's ${at.file} does not exist`);
        else if (!src.includes(at.has))
          out.push(`${row.action}: the window no longer does it (${at.file} lacks ${at.has})`);
      }
    }
  }
  for (const door of ["cli", "api", "mcp"] as const)
    for (const name of doors[door])
      if (!mapped[door].has(name)) out.push(`the ${door} door has ${name}, which no row maps`);
  return out;
}
