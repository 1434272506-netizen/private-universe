import { letterFields } from '../local-content.js';
import { surpriseFields } from '../surprise-store.js';
import { assertResult, requireNetwork } from './supabase.js';
import { createGardenSync } from './realtime.js';
import { createPhotos } from './photos.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateMs = value => value ? Date.parse(value) : null;
const sameValue = (a, b) => a === b
  || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9)
  || (a ?? null) === (b ?? null);
const matchesPatch = (existing, patch) => Object.entries(patch).every(([key, value]) => sameValue(existing[key], value));

export function createGardenData(connection, { space, own, partner }, onStatus) {
  const { client } = connection;
  const spaceId = space.id;
  const pending = new Map();
  function pendingId(kind, id) {
    if (UUID.test(id || '')) return id;
    if (!pending.has(kind)) pending.set(kind, crypto.randomUUID());
    return pending.get(kind);
  }
  async function readRows(table, signal) {
    const rows = [];
    for (let start = 0; ; start += 250) {
      const page = assertResult(await client.from(table).select('*').eq('space_id', spaceId)
        .order('created_at').order('id').range(start, start + 249).abortSignal(signal),
      '暂时无法读取共同收藏，请重试。');
      rows.push(...page);
      if (page.length < 250) return rows;
    }
  }
  const record = (table, id) => client.from(table).select('id,created_by').eq('id', id).eq('space_id', spaceId).maybeSingle();
  const refresh = name => sync.refresh(name);
  async function resolveDuplicateInsert(table, id, patch, failure) {
    const existing = assertResult(
      await client.from(table).select('*').eq('id', id).eq('space_id', spaceId).maybeSingle(),
      failure
    );
    if (!existing || existing.created_by !== own.id) return null;
    if (matchesPatch(existing, patch)) return committed(table, id);

    // 若前一次写入已落库但应答丢失，且记录尚未被对方改动、完成或归档，则就地更新为最终内容，避免重复记录或静默丢弃修改。
    const untouched = existing.updated_by === own.id
      && (table !== 'todos' || !existing.completed)
      && (table !== 'surprises' || existing.status === 'active');
    if (untouched) {
      let update = client.from(table).update(patch)
        .eq('space_id', spaceId)
        .eq('id', id)
        .eq('updated_by', own.id)
        .eq('updated_at', existing.updated_at);
      if (table === 'todos') update = update.eq('completed', false);
      if (table === 'surprises') update = update.eq('status', 'active');
      const updated = await update.select('id').maybeSingle();
      if (assertResult(updated, failure)) return committed(table, id);
    }

    if (pending.get(table) === id) pending.delete(table);
    await refresh(table).catch(() => {});
    const error = new Error('上一条提交其实已保存并被更新，列表已刷新；请核对后重新提交。');
    error.cause = { code: '409' };
    throw error;
  }
  async function save(table, id, patch, editing, failure, filter) {
    requireNetwork();
    let query = editing
      ? client.from(table).update(patch).eq('space_id', spaceId).eq('id', id)
      : client.from(table).insert({ ...patch, id, space_id: spaceId });
    if (filter) query = filter(query);
    const result = await query.select('id').maybeSingle();
    if (!editing && result.error?.code === '23505') {
      const resolved = await resolveDuplicateInsert(table, id, patch, failure);
      if (resolved) return resolved;
    }
    if (!assertResult(result, failure)) {
      const error = new Error('这条内容已被移除或收起，请重新打开。');
      error.cause = { code: 'P0002' };
      throw error;
    }
    return committed(table, id);
  }
  async function committed(table, id) {
    if (pending.get(table) === id) pending.delete(table);
    await refresh(table);
    return { id };
  }
  async function remove(table, id) {
    requireNetwork();
    const result = await client.from(table).delete().eq('space_id', spaceId).eq('id', id).select('id').maybeSingle();
    if (!assertResult(result, '移除尚未确认，请检查连接后重试。')) {
      const existing = assertResult(await record(table, id), '暂时无法确认移除结果，请重试。');
      if (existing) throw new Error('这条内容已收起，无法从这里移除。');
    }
    await refresh(table);
  }
  async function rpc(name, args, message) {
    requireNetwork();
    return assertResult(await client.rpc(name, args), message);
  }

  const photos = createPhotos(connection, spaceId, readRows, { save, refresh }, pendingId);
  const names = { [own.id]: own.display_name, [partner.id]: partner.display_name };
  const archiveSeenKey = `private-universe-v2:${own.id}:archive-seen`;
  let archiveSeen = {};
  try {
    const saved = JSON.parse(localStorage.getItem(archiveSeenKey));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) archiveSeen = saved;
  } catch {}
  const showSurprise = row => ({ ...row, archiveSeenAt: archiveSeen[row.id] || null });
  const sync = createGardenSync(client, spaceId, {
    photos: photos.load,
    async letters(signal) {
      return (await readRows('letters', signal)).map(row => ({
        id: row.id, title: row.title, body: row.content, from: row.signature, date: row.letter_date?.slice(0, 10) || '',
        identity: row.envelope_style, createdAt: dateMs(row.created_at), senderName: names[row.created_by],
        recipientName: names[row.recipient_id]
      }));
    },
    todos: signal => readRows('todos', signal),
    async surprises(signal) {
      return (await readRows('surprises', signal)).map(row => ({
        id: row.id, type: row.kind, title: row.title, body: row.content, answer: row.answer,
        color: row.balloon_color, identity: row.identity_color, position: { x: row.x, z: row.z },
        status: row.status, createdAt: dateMs(row.created_at), completedAt: dateMs(row.completed_at),
        bookmarks: { purple: row.purple_bookmark, green: row.green_bookmark },
        notes: { purple: row.purple_note, green: row.green_note }
      }));
    },
    async notifications(signal) {
      const started = Date.now();
      const data = assertResult(await client.rpc('garden_notifications', { p_space: spaceId }).abortSignal(signal), '暂时无法读取站内通知。');
      return { rows: data.rows, clockOffset: Date.parse(data.now) - (started + Date.now()) / 2 };
    }
  }, onStatus);

  const contentSnapshot = () => ({ memories: sync.get('photos'), letters: sync.get('letters') });
  return {
    start: sync.start, close: sync.close,
    content: {
      load: contentSnapshot,
      watch(listener) {
        sync.watch('photos', () => listener(contentSnapshot()));
        sync.watch('letters', () => listener(contentSnapshot()));
      },
      saveMemory: photos.save,
      async saveLetter(value) {
        const { title, body, from, date, identity } = letterFields(value);
        return save('letters', value.id || pendingId('letters', value.requestId), {
          title, content: body, signature: from, letter_date: date || null, envelope_style: identity
        }, Boolean(value.id), '信件尚未确认保存，请检查连接后重试。');
      },
      async remove(kind, id) {
        await remove(kind === 'memory' ? 'photos' : 'letters', id);
        if (kind === 'memory') photos.cleanRetired();
      }
    },
    todos: {
      watch: listener => sync.watch('todos', listener),
      save(id, content, requestId) {
        const value = content.trim();
        if (!value || value.length > 300) throw new Error('请填写 1–300 字的待办事项。');
        return save('todos', id || pendingId('todos', requestId), { content: value }, Boolean(id), '待办尚未确认保存，请重试。');
      },
      complete: (id, completed) => save('todos', id, { completed }, true, '待办状态尚未确认保存，请重试。'),
      remove: id => remove('todos', id)
    },
    surprises: {
      loadSurprises: () => sync.get('surprises').map(showSurprise),
      watch: listener => sync.watch('surprises', listener),
      saveSurprise(value) {
        const item = surpriseFields(value);
        return save('surprises', value.id || pendingId('surprises', value.requestId), {
          kind: item.type, title: item.title, content: item.body, answer: item.answer,
          balloon_color: item.color, identity_color: item.identity, x: item.position.x, z: item.position.z
        }, Boolean(value.id), '惊喜尚未确认保存，请重试。', value.id ? query => query.eq('status', 'active') : null);
      },
      async completeSurprise(id) {
        const changed = await rpc('archive_garden_surprise', { p_id: id }, '暂时无法把惊喜收进长椅档案。');
        await refresh('surprises');
        return { changed };
      },
      deleteSurprise: id => remove('surprises', id),
      decorateArchive(id, { identity, note, bookmark }) {
        if (!['purple', 'green'].includes(identity)) throw new Error('请选择一种署名颜色。');
        const patch = {};
        if (note != null) patch[`${identity}_note`] = note.trim();
        if (bookmark != null) patch[`${identity}_bookmark`] = bookmark;
        return save('surprises', id, patch, true, '档案尚未确认保存，请重试。', query => query.eq('status', 'archived'));
      },
      async markArchiveSeen(id) {
        archiveSeen[id] = Date.now();
        localStorage.setItem(archiveSeenKey, JSON.stringify(archiveSeen));
      }
    },
    notices: {
      watch: listener => sync.watch('notifications', listener),
      async markRead(id) {
        await rpc('mark_garden_notice', { p_id: id }, '暂时无法保存通知状态。');
      },
      async invite(scene) {
        const id = pendingId('invite');
        await rpc('invite_garden_scene', { p_id: id, p_scene: scene }, '邀请尚未确认送达，请重试。');
        pending.delete('invite');
        await refresh('notifications');
      },
      async decide(id, accept) {
        const changed = await rpc('decide_garden_scene', { p_id: id, p_accept: accept }, '暂时无法回应邀请，请重试。');
        await refresh('notifications');
        return changed;
      }
    }
  };
}
