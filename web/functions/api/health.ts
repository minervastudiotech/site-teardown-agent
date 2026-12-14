import { loadGuardConfig } from "../../../engine/src/budget.ts";

export const onRequestGet: PagesFunction = async (context) => {
  const guards = loadGuardConfig(context.env);
  guards.persistence = "memory";
  return Response.json(
    {
      ok: true,
      service: "site-teardown-agent",
      guards,
      counters: "in-memory inside the audit isolate; this health response does not share that tally",
    },
    { headers: { "cache-control": "no-store" } },
  );
};
