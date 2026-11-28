import { createClient } from '@supabase/supabase-js';
import { supabaseConfig } from './config.js';

export function connectSupabase() {
  const config = supabaseConfig(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
  if (!config) return null;
  return {
    ...config,
    client: createClient(config.url, config.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      },
      realtime: { timeout: 8000 }
    })
  };
}

export function requireNetwork() {
  if (!navigator.onLine) throw new Error('当前设备未联网，请重新连接后再试。');
}

export function assertResult(result, label) {
  if (!result.error) return result.data;
  if (!navigator.onLine || result.status === 0 || result.error.name === 'AuthRetryableFetchError') {
    throw new Error('暂时连不上云端，请检查网络后再试。', { cause: result.error });
  }
  if (result.status === 401) throw new Error('登录已失效，请重新验证邮箱。', { cause: result.error });
  throw new Error(label, { cause: result.error });
}

export async function getGardenMembership(client, session) {
  const [spaces, profiles] = await Promise.all([
    client.from('spaces').select('id,name'),
    client.from('profiles').select('id,display_name,identity_color')
  ]);
  const rooms = assertResult(spaces, '共同空间暂时没有打开，请重试。');
  const members = assertResult(profiles, '暂时无法读取共同空间成员，请重试。');
  if (rooms.length !== 1 || members.length !== 2) {
    throw new Error('共同空间需要绑定两个账户。请核对 Supabase 成员设置。');
  }
  const own = members.find(profile => profile.id === session.user.id);
  const partner = members.find(profile => profile.id !== session.user.id);
  if (!own) throw new Error('这个邮箱尚未绑定到共同空间。');
  return { space: rooms[0], own, partner };
}
