import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { GUIDE_TOPICS } from "../src/mcp/guide";
import { handleMcp } from "../src/mcp/server";
import { snippetsFor } from "../src/snippets";

const env = { ADMIN_TOKEN: "test-token", PUBLIC_URL: "https://logs.example.test" } as unknown as Env;
const app = new Hono<{ Bindings: Env }>();
app.all("/mcp", handleMcp);

async function rpc(method: string, params: Record<string, unknown> = {}, token = "test-token") {
  const res = await app.fetch(
    new Request("https://logs.example.test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as any };
}

const callText = async (name: string, args: Record<string, unknown> = {}) => {
  const { body } = await rpc("tools/call", { name, arguments: args });
  return { text: body.result.content[0].text as string, isError: body.result.isError === true };
};

describe("mcp", () => {
  it("rejects a wrong token", async () => {
    expect((await rpc("tools/list", {}, "nope")).status).toBe(401);
  });

  it("sends agent instructions at initialize", async () => {
    const { body } = await rpc("initialize", { protocolVersion: "2025-06-18" });
    const text = body.result.instructions as string;
    expect(text).toContain("https://logs.example.test");
    expect(text).toContain('guide("add_app")');
    expect(text).toContain("set_issue_status");
    // Clients truncate long instructions; the details live in the guide tool.
    expect(text.length).toBeLessThan(2000);
  });

  it("lists the tools agents need", async () => {
    const { body } = await rpc("tools/list");
    const tools = body.result.tools as { name: string; description: string; inputSchema: { type: string } }[];
    const names = tools.map((t) => t.name);
    for (const n of ["overview", "list_projects", "get_project", "create_project", "update_project", "list_issues", "get_issue", "search_logs", "set_issue_status", "guide"]) {
      expect(names).toContain(n);
    }
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
    }
  });

  it("serves every guide topic", async () => {
    for (const topic of GUIDE_TOPICS) {
      const { text, isError } = await callText("guide", { topic });
      expect(isError).toBe(false);
      expect(text.length).toBeGreaterThan(300);
      expect(text).not.toMatch(/undefined|\[object Object\]/);
    }
    const all = (await callText("guide")).text;
    for (const heading of ["# BeeLogs for agents", "# Add an app", "# Check errors", "# Triage", "# Troubleshooting", "# Limits"]) {
      expect(all).toContain(heading);
    }
    expect(all).toContain("https://logs.example.test/projects/<name>");
  });

  it("refuses an unknown guide topic", async () => {
    const r = await callText("guide", { topic: "nope" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("add_app");
  });

  it("asks for a field when update_project has nothing to change", async () => {
    // projectArg needs the DB only when a project is given; an empty project is a usage error.
    const r = await callText("update_project", {});
    expect(r.isError).toBe(true);
  });
});

describe("cloudflare snippet", () => {
  it("covers Durable Objects, Hono and console logs", () => {
    const cf = snippetsFor("https://k@logs.example.test/1", "https://logs.example.test", "k").find((s) => s.id === "cloudflare")!;
    expect(cf.code).toContain("withSentry(sentry");
    expect(cf.code).toContain("instrumentDurableObjectWithSentry");
    expect(cf.code).toContain("captureException");
    expect(cf.code).toContain("consoleLoggingIntegration");
  });
});
