export default { async fetch(req, env) {
  const list = await req.json(); const out = [];
  for (const { name, sql, params = [] } of list) {
    try {
      const t = Date.now();
      const r = await env.DB.prepare(sql).bind(...params).all();
      let plan = [];
      try { plan = (await env.DB.prepare("EXPLAIN QUERY PLAN " + sql).bind(...params).all()).results.map((x) => x.detail); } catch {}
      out.push({ name, rows_read: r.meta.rows_read, rows_written: r.meta.rows_written, n: r.results.length, bytes: JSON.stringify(r.results).length, ms: Date.now() - t, plan });
    } catch (e) { out.push({ name, error: e.message }); }
  }
  return Response.json(out);
} };
