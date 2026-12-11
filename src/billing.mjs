import { QUOTA_PER_USD, timeout } from './api.mjs';

const natural = n => Number.isSafeInteger(n) && n >= 0;
export function dayOf(ms) {
  const end = Math.floor(ms / 1000);
  const start = Math.floor((end + 28800) / 86400) * 86400 - 28800;
  const date = new Date((start + 28800) * 1000).toISOString().slice(0, 10);
  return { start, end, date, resetsAt: (start + 86400) * 1000 };
}
function settingDate(user) {
  try {
    const settings = typeof user.setting === 'string' ? JSON.parse(user.setting) : user.setting;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
    const date = settings.allowance_date;
    if (date === undefined || date === '') return '';
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  } catch { return null; }
}
export async function allowance(user, day, read, wantReceipt) {
  const date = settingDate(user);
  if (date === day.date && !wantReceipt) return { kind: 'claimed' };
  // The reward log can catch up after the account's allowance_date changes.
  let items;
  try { items = (await read('/api/log/self?p=1&size=20&type=1')).items; } catch {}
  if (Array.isArray(items)) {
    for (const row of items) {
      if (row?.type !== 1 || (row.user_id != null && String(row.user_id) !== String(user.id)) ||
          !Number.isSafeInteger(row.created_at) || row.created_at < day.start ||
          row.created_at >= day.resetsAt / 1000 || row.created_at > Math.floor(Date.now() / 1000)) continue;
      const match = /^Daily allowance\s*[＄$]\s*(\d+(?:\.\d+)?)(?:\s|$)/i.exec(String(row.content ?? '').trim());
      if (match && Number.isFinite(Number(match[1]))) {
        return { kind: 'claimed', amount: match[1], receivedAt: row.created_at };
      }
    }
  }
  if (date === day.date) return { kind: 'claimed' };
  return { kind: date !== null && date < day.date && Array.isArray(items) ? 'available' : 'unknown' };
}

export async function dailySpend(read, day, uid, parentSignal) {
  const signal = timeout(parentSignal, 7000);
  const range = 'type=2&start_timestamp=' + day.start + '&end_timestamp=' + day.end;
  const get = path => read(path, signal);
  const stat = get('/api/log/self/stat?' + range).then(v => natural(v.quota) ? v.quota : null).catch(() => null);
  let requests = null;
  // Support both common New API pagination parameters; only trust the echoed page.
  async function counts() {
    const size = 50;
    const page = async (p, expected) => {
      const info = await get('/api/log/self?' + range + '&p=' + p + '&page_size=' + size + '&size=' + size);
      const pageSize = info.page_size ?? info.size;
      const number = info.page ?? info.p;
      if (number !== p || !natural(pageSize) || pageSize < 1 || pageSize > size ||
          !natural(info.total) || !Array.isArray(info.items) || (expected && (expected.total !== info.total || expected.size !== pageSize)) ||
          info.items.length !== Math.min(pageSize, info.total - (p - 1) * pageSize)) throw new Error();
      if (p === 1) requests = info.total;
      let tokens = 0;
      for (const row of info.items) {
        if (row?.type !== 2 || (row.user_id != null && String(row.user_id) !== String(uid)) ||
            !natural(row.created_at) || row.created_at < day.start || row.created_at > day.end ||
            !natural(row.prompt_tokens) || !natural(row.completion_tokens)) throw new Error();
        tokens += row.prompt_tokens + row.completion_tokens;
      }
      return { size: pageSize, total: info.total, tokens };
    };
    const first = await page(1);
    const last = Math.ceil(first.total / first.size);
    if (last > 60) return null;
    let tokens = first.tokens;
    for (let p = 2; p <= last; p += 3) {
      signal.throwIfAborted();
      const pages = await Promise.all(Array.from({ length: Math.min(3, last - p + 1) }, (_, i) => page(p + i, first)));
      for (const part of pages) tokens += part.tokens;
    }
    return natural(tokens) ? tokens : null;
  }
  const [quota, tokens] = await Promise.all([stat, counts().catch(() => null)]);
  const money = quota === null ? '金额未知' : (quota / QUOTA_PER_USD).toFixed(4) + ' USD';
  return [money, requests === null ? '请求数未知' : requests + ' 次请求',
    tokens === null ? 'tokens 未知' : tokens + ' tokens'].join(' · ');
}

export function wallet(user, day, state, spend) {
  if (!natural(user.quota)) throw new Error('FreeGG 未返回有效的钱包余额');
  const left = user.quota / QUOTA_PER_USD;
  const window = { name: '账户额度', unit: 'USD', balance: left };
  if (natural(user.used_quota) && natural(user.quota + user.used_quota)) {
    window.amount = user.used_quota / QUOTA_PER_USD;
    window.limit = (user.quota + user.used_quota) / QUOTA_PER_USD;
  }
  const display = { claimed: '本轮已签到', available: '本轮待领取', unknown: '签到未确认' }[state.kind];
  return { plan: '钱包余额', balance: left.toFixed(2) + ' USD', windows: [window,
    { name: '今日消费', display: spend, aside: true },
    { name: '每日签到', display, aside: true, ...(state.kind === 'unknown' ? {} : { resetsAt: day.resetsAt }) },
  ] };
}
