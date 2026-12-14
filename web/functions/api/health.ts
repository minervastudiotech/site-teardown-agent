export const onRequestGet: PagesFunction = async () => {
  return Response.json({ ok: true, service: "site-teardown-agent" }, { headers: { "cache-control": "no-store" } });
};
