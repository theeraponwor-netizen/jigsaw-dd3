// Netlify Function: Turso credentials stay on the server.
const DB_URL = process.env.TURSO_DATABASE_URL;
const DB_TOKEN = process.env.TURSO_AUTH_TOKEN;

function arg(v) {
  if (v === null || v === undefined) return { type: 'null' };
  if (typeof v === 'number') return Number.isInteger(v)
    ? { type: 'integer', value: String(v) }
    : { type: 'float', value: v };
  return { type: 'text', value: String(v) };
}

function allowed(sql) {
  const s = sql.replace(/\s+/g, ' ').trim().toLowerCase();
  // Strict allow-list for the statements used by this game. No arbitrary SQL endpoint.
  const exact = [
    /^create table if not exists results \( id integer primary key autoincrement, player_name text not null, pieces integer not null, time_ms integer not null, moves integer not null, mode text not null, room_code text, created_at text not null\)$/,
    /^create table if not exists rooms \( code text primary key, pieces integer not null, image text not null, order_json text not null, host_name text not null, guest_name text, status text not null default 'waiting', started_at integer, host_progress integer default 0, guest_progress integer default 0, host_time integer, guest_time integer, created_at integer not null\)$/,
    /^insert into results \(player_name, pieces, time_ms, moves, mode, room_code, created_at\) values \(\?, \?, \?, \?, \?, \?, \?\)$/,
    /^select player_name, pieces, time_ms, moves, mode, created_at from results (where pieces = \? )?order by time_ms asc limit 20$/,
    /^insert into rooms \(code, pieces, image, order_json, host_name, status, created_at\) values \(\?, \?, \?, \?, \?, 'waiting', \?\)$/,
    /^select guest_name from rooms where code = \?$/,
    /^update rooms set status = 'playing', started_at = \? where code = \?$/,
    /^select pieces, image, order_json, host_name, guest_name, status from rooms where code = \?$/,
    /^update rooms set guest_name = \? where code = \? and guest_name is null$/,
    /^select status, started_at from rooms where code = \?$/,
    /^update rooms set (host|guest)_progress = \? where code = \?$/,
    /^select (host|guest)_progress as p, (host|guest)_time as t from rooms where code = \?$/,
    /^update rooms set (host|guest)_time = \?, (host|guest)_progress = 100 where code = \?$/,
    /^update rooms set (host|guest)_time = -1 where code = \?$/
  ];
  return exact.some(re => re.test(s));
}

async function runTurso(query, params = []) {
  const endpoint = DB_URL.replace(/^libsql:/, 'https:').replace(/\/$/, '') + '/v2/pipeline';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${DB_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [
      { type: 'execute', stmt: { sql: query, args: params.map(arg) } },
      { type: 'close' }
    ] })
  });
  if (!response.ok) throw new Error(`Turso HTTP ${response.status}`);
  const payload = await response.json();
  const result = payload.results?.[0];
  if (!result || result.type === 'error') throw new Error(result?.error?.message || 'Turso returned an invalid response');
  const raw = result.response.result;
  const rows = (raw.rows || []).map(row => Object.fromEntries(row.map((cell, i) => [
    raw.cols[i].name,
    cell.type === 'null' ? null : cell.type === 'integer' ? Number(cell.value) : cell.value
  ])));
  return { rows, affected: raw.affected_row_count || 0 };
}

export default async (request) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), { status: 405, headers });
  if (!DB_URL || !DB_TOKEN) return new Response(JSON.stringify({ ok: false, error: 'ผู้ดูแลระบบยังไม่ได้ตั้งค่า Turso ใน Netlify' }), { status: 503, headers });
  try {
    const body = await request.json();
    const { query, params = [] } = body || {};
    if (typeof query !== 'string' || query.length > 3000 || !Array.isArray(params) || params.length > 10 || !allowed(query)) {
      return new Response(JSON.stringify({ ok: false, error: 'คำสั่งไม่อยู่ในรายการที่อนุญาต' }), { status: 400, headers });
    }
    if (params.some(v => !(v === null || ['string', 'number'].includes(typeof v)) || (typeof v === 'string' && v.length > 1200000) || (typeof v === 'number' && !Number.isFinite(v)))) {
      return new Response(JSON.stringify({ ok: false, error: 'ข้อมูลที่ส่งมาไม่ถูกต้องหรือมีขนาดใหญ่เกินไป' }), { status: 400, headers });
    }
    const result = await runTurso(query, params);
    return new Response(JSON.stringify({ ok: true, ...result }), { status: 200, headers });
  } catch (error) {
    return new Response(JSON.stringify({ ok: false, error: error.message || 'เกิดข้อผิดพลาดภายในระบบ' }), { status: 500, headers });
  }
};
