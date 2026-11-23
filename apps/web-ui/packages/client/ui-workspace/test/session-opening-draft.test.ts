import assert from "node:assert/strict";
import { it } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import type {
  ISessions,
  SessionBinding,
  SessionListState,
  SessionReference,
} from "@deepseek-ai/dsh-api-session-controller/client";
import type {
  IWorkspaces,
  WorkspaceSnapshot,
} from "@deepseek-ai/dsh-api-workspace-controller/client";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { SessionId } from "@deepseek-ai/dsh-session/types";
import type { WorkspaceId } from "@deepseek-ai/dsh-workspace/types";
import { UiWorkspaceService } from "../src/client/navigation.ts";

function createHarness() {
  const sessionA = SessionId("session-a");
  const lostDraft = SessionId("draft-lost-1");
  const ws1 = "ws-1" as WorkspaceId;
  const listStore = createSnapshotStore<SessionListState>({
    ids: [sessionA],
    byId: {
      [sessionA]: {
        id: sessionA,
        displayTitle: "A",
        running: false,
        blank: false,
        updatedAt: 1,
        retainedBy: {},
      },
    },
    phase: "ready",
    projectionsBySession: {},
  });
  const workspacesStore = createSnapshotStore<WorkspaceSnapshot>({
    items: [
      {
        workspaceId: ws1,
        path: "/tmp/ws-1",
        title: "WS 1",
        sessionIds: [],
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      },
    ],
    phase: "ready",
    canStartProjectless: true,
    pinnedSessionIds: [],
    archivedSessionIds: [],
  });

  let navController = new AbortController();
  const panelSelections: Array<string | null> = [];
  const retainedMain: SessionId[] = [];
  const releasedMain: SessionId[] = [];
  const createCalls: Array<{ sessionId?: SessionId }> = [];
  const loadSummaryCalls: SessionId[] = [];
  let createOutcome: () => Promise<SessionId> = async () => {
    throw new Error("unexpected create");
  };

  const bindings = new Map<SessionId, SessionBinding>();
  const ensureBinding = (id: SessionId): SessionBinding => {
    let existing = bindings.get(id);
    if (existing !== undefined) return existing;
    const sessionSnapshot = createSnapshotStore({
      sessionId: id,
      openState: "open",
      running: false,
      blank: listStore.getSnapshot().byId[id]?.blank ?? true,
      removed: false,
      subagent: null,
      promptError: null,
    });
    existing = { sessionId: id, session: sessionSnapshot } as unknown as SessionBinding;
    bindings.set(id, existing);
    return existing;
  };

  const sessions: Partial<ISessions> = {
    list: listStore,
    create: async (opts) => {
      createCalls.push({ ...opts });
      const id = await createOutcome();
      listStore.update((draft) => {
        if (!draft.ids.includes(id)) draft.ids.push(id);
        draft.byId[id] = {
          id,
          displayTitle: id,
          running: false,
          blank: true,
          updatedAt: Date.now(),
          retainedBy: {},
        };
      });
      return id;
    },
    loadSummary: async (sessionId) => {
      loadSummaryCalls.push(sessionId);
    },
    retain: (target, options) => {
      const id = typeof target === "string" ? target : target.childSessionId;
      const isMain = options?.source === "mainView";
      if (isMain) retainedMain.push(id);
      return {
        sessionId: id,
        binding: ensureBinding(id),
        release: () => {
          if (isMain) releasedMain.push(id);
        },
      } as unknown as SessionReference;
    },
    binding: (id) => ensureBinding(id),
    subagentAddress: () => undefined,
  };

  const workspaces: Partial<IWorkspaces> = {
    list: workspacesStore,
  };

  const ctx = new Context();
  ctx.provide(
    "layout" as never,
    {
      beginNavigation: () => {
        navController.abort();
        navController = new AbortController();
        return navController.signal;
      },
      selectPanel: (panel: string | null) => {
        navController.abort();
        panelSelections.push(panel);
      },
    } as never,
  );
  ctx.provide(
    "locale" as never,
    {
      bind: () => (key: string) => key,
    } as never,
  );

  const service = new UiWorkspaceService(
    ctx,
    {} as never,
    workspaces as IWorkspaces,
    sessions as ISessions,
    { pinSessionOrder: () => {} },
    () => {},
  );

  return {
    service,
    sessionA,
    lostDraft,
    createCalls,
    loadSummaryCalls,
    retainedMain,
    setCreateOutcome: (next: () => Promise<SessionId>) => {
      createOutcome = next;
    },
  };
}

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

it("re-materializes a Host-restart-lost draft identity instead of resolving it as a thread", async () => {
  const h = createHarness();
  h.setCreateOutcome(async () => h.lostDraft);
  h.service.openSession(h.lostDraft);
  await settle();

  // The service's own initial Session restoration may call create() without an
  // id; only the draft-identity recreations are under test here.
  assert.deepEqual(
    h.createCalls.filter((call) => call.sessionId !== undefined),
    [{ sessionId: h.lostDraft }],
  );
  assert.deepEqual(
    h.loadSummaryCalls,
    [],
    "a dropped draft must not be resolved through a thread summary read",
  );
  assert.deepEqual(h.retainedMain, [h.lostDraft]);
  assert.equal(h.service.opening.getSnapshot().state, "idle");
});

it("surfaces draft re-creation failure in opening and retries through create", async () => {
  const h = createHarness();
  h.setCreateOutcome(async () => {
    throw Object.assign(new Error("host offline"), {
      name: "SessionCreateError",
      rpcError: { code: "host/offline", message: "The Host is disconnected." },
    });
  });
  h.service.openSession(h.lostDraft);
  await settle();

  const errorState = h.service.opening.getSnapshot();
  assert.equal(errorState.state, "error");
  assert.equal(errorState.sessionId, h.lostDraft);
  assert.equal(h.loadSummaryCalls.length, 0);

  h.setCreateOutcome(async () => h.lostDraft);
  h.service.retryOpening();
  await settle();

  assert.deepEqual(
    h.createCalls.filter((call) => call.sessionId !== undefined),
    [{ sessionId: h.lostDraft }, { sessionId: h.lostDraft }],
  );
  assert.deepEqual(h.retainedMain, [h.lostDraft]);
  assert.equal(h.service.opening.getSnapshot().state, "idle");
});
