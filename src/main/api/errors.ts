/**
 * Every `error` code the API answers (docs/ux/PROGRAMMABILITY.md PG-A7). Every refusal has one
 * shape, `{error: <code>, message, ...details}`; the codes are listed here once, each route names
 * the ones it answers in its `RouteDoc.errors`, and the OpenAPI file lists both.
 *
 * A code is a contract: clients keep it (the CLI's exit codes and hints, stored failure reasons),
 * so a code is never renamed. A new refusal gets a new code here first; `tests/api-errors.test.ts`
 * fails on a code in the source that this list lacks.
 */

export const ERROR_CODES = {
  already_answered: "This agent already answered that question in the ask box: that is done.",
  already_final: "The final pass already ran; send `force` to run it again.",
  already_recording: "A call is already recording; `already_recording` names it.",
  apps_unavailable: "One app cannot be captured on this system; the message says why.",
  bad_bind: "The share's `bind` is not `tailnet`, `lan` or an IPv4 address.",
  bad_entry: "The vocabulary entry is not valid.",
  bad_expires: "The share's `expires` is not one of the accepted values.",
  bad_field: "A body field is missing its type or value; `field` names it.",
  bad_header: "A request header is not valid.",
  bad_host: "The Host header is not one akou answers on.",
  bad_json: "The body is not a JSON object.",
  bad_memo: "The memo is not valid.",
  bad_multipart: "The body is not valid `multipart/form-data`.",
  bad_param: "A query parameter is out of range or not one of its values; `param` names it.",
  bad_range: "The Range header asks for bytes outside the file.",
  bad_setting: "A setting is unknown or its value is refused; `errors` lists why.",
  bad_speaker: "Not a speaker id of the call.",
  bad_template: "The notes template is unknown or not valid.",
  bad_term: "The vocabulary term is not valid.",
  bad_workspace: "The workspace name is not valid.",
  body_too_large: "The body is over its size limit.",
  browser_request: "A request from a browser, refused by the desktop app.",
  busy: "The call's files are being written or cannot move now; retry in a moment.",
  call_starting: "A recording is still starting, so akou did not quit; try again in a moment.",
  call_word: "The term is the call's own word, not a vocabulary file's.",
  callback_not_allowed: "The callback URL's host is not on this key's callback host list.",
  cancelled: "The request or the work it waited on was stopped before it finished.",
  capture_failed: "The capture helper could not start; `stage` says where.",
  config_file_invalid:
    "config.json is not a JSON object, so a save would overwrite it; fix or remove the file first.",
  cursor_stale: "The cursor is older than what the call still holds; read again from the start.",
  decode_failed: "The audio could not be decoded.",
  devices_unavailable: "The capture helper cannot list the devices; `helper` says why.",
  diarize_unavailable:
    "The job asked for speaker labels and no `akou-diarize` helper is here; the message names the settings that fix it.",
  dictation_busy: "A dictation is already running.",
  dictation_off: "Dictation is off (`dictation.enabled`).",
  dictation_starting: "The dictation helper is still starting.",
  engine_unavailable:
    "A speech engine of the job's preset is down or could not load, so the job failed rather than come back with its text missing.",
  enhance_running: "The notes of this call are being written already.",
  export_not_configured: "No export folder: set `export.dir` or name one.",
  final_running: "The final pass of this call is running.",
  final_unavailable: "The final pass cannot run on this machine.",
  folder_taken: "The folder the call would move to exists already.",
  forbidden: "The key's scope does not reach this route.",
  gone: "The job was deleted, or passed the `retain_days` akou keeps one from its creation.",
  idempotency_conflict: "The Idempotency-Key was used with another file or other options.",
  insufficient_storage:
    "The server's disk is under the free space it keeps, so it takes no upload now; retrying does not help until space is freed.",
  internal: "An unexpected failure inside akou.",
  interrupted: "The job was running when the server stopped.",
  json_required: "A request that changes something needs `Content-Type: application/json`.",
  key_exists: "A key with that name exists already.",
  keychain: "The system keychain refused to store a secret.",
  keys_busy: "The key store is busy; retry.",
  keys_file_invalid:
    "keys.json does not read as a keys file, so an edit would drop its keys; fix or remove it first.",
  last_refused: "`last` is not accepted here; name the call or use `live`.",
  line_changed: "The line changed while it was being fixed.",
  live_call: "The call is recording; wait for it to end or stop it first.",
  local_only:
    "Voices are reached only from this computer: the window or the akou CLI, never a key.",
  locked: "Another writer holds the call's log.",
  log_closed: "The call's log is closed.",
  method_not_allowed: "The path exists, with other methods.",
  mic_line: "A line from your microphone is always you; its speaker does not change.",
  missing_field: "A required body field or part is missing; `field` names it.",
  model_download_failed: "The model the job waited on could not be downloaded.",
  model_in_use: "The model is in use or downloading.",
  models_missing: "The speech models are not downloaded yet.",
  multipart_required: "An upload needs `Content-Type: multipart/form-data`.",
  no_ask: "The call has no question with that ask id.",
  no_audio: "There is no audio to send.",
  no_calls: "There are no calls yet, so `last` names none.",
  no_draft_box: "The draft box needs the desktop window.",
  no_lan: "No private LAN address on this machine.",
  no_live_call: "Nothing is recording, so `live` names no call; `last` names the latest.",
  no_engine:
    "This server carries no speech engine (the single-file CLI); the message names the image or the checkout that has one.",
  no_live_engine: "No streaming model can run the live words here; the message says why.",
  no_remote: "No remote dictation server is set.",
  no_tailnet: "This machine is not on a tailnet.",
  no_target: "There is no field to put the text into.",
  no_text: "The dictation has no text.",
  no_voice: "The speaker has no name found by voice to refuse.",
  not_dictating: "No dictation is listening.",
  not_done: "The job has not finished; `status` says where it is.",
  not_ended: "The call is still recording.",
  not_found: "The thing named does not exist.",
  not_implemented: "Not built yet.",
  not_imported: "Nothing to import.",
  not_kept: "The job did not ask `keep_audio`, so its upload was deleted when it ended.",
  not_live: "The call is not recording.",
  not_action: "The note is not an action, so it cannot be ticked.",
  not_merged: "The speaker is not merged into anyone.",
  not_named: "The speaker has no typed name to clear.",
  speaker_changed: "The speaker was merged or split while the request ran. Try again.",
  not_paused: "The call is not paused.",
  not_ready: "akou is still starting.",
  not_recording: "The call is not recording.",
  not_restartable: "The call cannot get a new part in its state.",
  not_trashed: "The call is not in the trash.",
  pass_running: "The vocabulary pass of this call is running.",
  permission: "The system refused the capture permission; `stage` says which.",
  preset_unavailable: "The preset or model cannot run now; the message says why.",
  provider_unavailable: "No language model provider can answer; `reason` says why.",
  queue_full: "The queue is full; retry after `retry_after_s` seconds.",
  quitting: "akou is quitting.",
  refused: "The log refused the event.",
  remote_refused: "The remote server the job was sent to refused it.",
  restart_in_progress: "A restart of this call is already running.",
  share_port: "The share could not get its port.",
  stale_restart: "The last audio is over an hour old; restart with `force`.",
  term_exists: "The vocabulary file has the term already.",
  too_long: "The audio is longer than the length limit.",
  transcription_failed: "The transcription failed.",
  unauthorized: "A valid bearer token is required.",
  unknown_field: "The body has a field the route does not take; `field` names it.",
  unknown_model: "No model of that name in the catalog.",
  unsupported_language:
    "A `languages[]` code is one no engine here can choose; `codes` names them.",
  upgrade_required: "The route is a WebSocket; send `Upgrade: websocket`.",
  vocab_file_invalid: "The vocabulary file could not be read.",
  voices_file_invalid: "voices.yaml could not be read; fix or delete it by hand.",
  voices_not_saved:
    "What was forgotten, renamed or cleared could not be saved in voices.yaml or beside it (its tombstones file); nothing was changed.",
  voices_off: "Voice recognition is off (`voices.enabled`), or this is a server, which has none.",
  workspace_not_folder: "The workspace's name is taken by something that is not a folder.",
} as const satisfies Record<string, string>;

export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * Codes answered before any route matches, so no operation of the OpenAPI file lists them: a path
 * that exists with other methods (405), and `not_found` for a path that does not exist at all.
 */
export const UNROUTED_ERRORS: readonly ErrorCode[] = ["method_not_allowed", "not_found"];

/** The refusals of a route, by HTTP status. */
export type RouteErrors = Readonly<Partial<Record<number, readonly ErrorCode[]>>>;

/** Several sets of refusals as one, each status's codes once and sorted. */
export function errorsOf(...sets: (RouteErrors | undefined)[]): RouteErrors {
  const out = new Map<number, Set<ErrorCode>>();
  for (const s of sets) {
    for (const [status, codes] of Object.entries(s ?? {})) {
      const n = Number(status);
      const into = out.get(n) ?? new Set<ErrorCode>();
      for (const c of codes ?? []) into.add(c);
      out.set(n, into);
    }
  }
  return Object.fromEntries(
    [...out.entries()].sort(([a], [b]) => a - b).map(([s, codes]) => [s, [...codes].sort()]),
  );
}
