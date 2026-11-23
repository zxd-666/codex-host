import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { DataDir } from "../src/store.ts";
import { Workspaces } from "../src/workspaces.ts";
import { EventHub, RpcRegistry, StreamRegistry } from "../src/transport.ts";
import { ChSessions } from "../src/ch-sessions.ts";
import { FakeChHost } from "./support/ch-host.ts";

const LOST_DRAFT = "draft-b3ec580f-f626-4929-a07b-2502365678a9";

async function setup(root: string) {
  const host = new FakeChHost();
  const data = new DataDir(root),
    events = new EventHub(root),
    workspaces = new Workspaces(data, root),
    sessions = new ChSessions(host, workspaces, events),
    rpc = new RpcRegistry();
  sessions.register(rpc, new StreamRegistry());
  sessions.registerCommands(rpc);
  return { host, sessions, rpc };
}

it("reports a restart-lost draft direct link as not-found without forwarding it to the Host", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ch-web-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { host, sessions, rpc } = await setup(root);
  t.after(() => sessions.close());

  const result = await rpc.dispatch("session/list", { args: { request: { sessionId: LOST_DRAFT } } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "session/not-found");
  assert.equal(
    host.requests.some((request) => JSON.stringify(request.params).includes(LOST_DRAFT)),
    false,
    "the draft namespace must never be forwarded to the Host as a thread identity",
  );
});

it("still resolves an unknown real thread identity through the Host", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ch-web-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { host, sessions, rpc } = await setup(root);
  t.after(() => sessions.close());

  const result = await rpc.dispatch("session/list", {
    args: { request: { sessionId: "022ed464-a2d7-4f61-bb99-68e309e8721e" } },
  });
  assert.equal(result.ok, false);
  assert.notEqual(result.error.code, "session/not-found");
  assert.equal(
    host.requests.some((request) => request.method === "codexhost/thread/inspect"),
    true,
    "non-draft identities keep resolving through the Host",
  );
});
