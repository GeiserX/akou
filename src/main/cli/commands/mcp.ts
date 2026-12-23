/** `akou mcp`: the MCP server on stdin and stdout (docs/DESIGN.md section 6.4). */

import { bool } from "../args.ts";
import { EXIT } from "../client.ts";
import type { Command } from "../context.ts";

export const mcpCommand: Command = {
  name: "mcp",
  summary: "Serve MCP on stdin and stdout for an agent (a thin client of the local API)",
  usage: "akou mcp [--read-only]",
  flags: {
    json: { type: "boolean", desc: "ignored: MCP already speaks JSON-RPC on stdout" },
    "read-only": {
      type: "boolean",
      desc: "list only the tools that change nothing; AKOU_MCP_READONLY=1 does the same",
    },
  },
  notes: [
    "AKOU_URL serves a remote akou instead of the app here; a plain http AKOU_URL to another machine is refused (the key would cross the network unencrypted) unless AKOU_ALLOW_HTTP=1.",
  ],
  examples: ["akou mcp", "akou mcp --read-only"],
  run: async (ctx, p) => {
    // Loaded only here, so the SDK never slows down the other commands.
    const { plainHttpRefusal, runMcpStdio } = await import("../../mcp/server.ts");
    const refusal = plainHttpRefusal(ctx.io.env);
    if (refusal) {
      ctx.io.err(`akou mcp: ${refusal}`);
      return EXIT.usage;
    }
    const envReadOnly = (ctx.io.env.AKOU_MCP_READONLY ?? "").trim().toLowerCase();
    await runMcpStdio({
      client: ctx.client,
      version: ctx.version,
      remote: !!ctx.io.env.AKOU_URL?.trim(),
      readOnly: bool(p, "read-only") || envReadOnly === "1" || envReadOnly === "true",
    });
    return EXIT.ok;
  },
};
