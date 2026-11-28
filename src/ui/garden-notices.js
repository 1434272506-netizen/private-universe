const ATMOSPHERES = { dawn: '金色晨曦', day: '春日暖阳', sunset: '蜜桃晚霞', night: '银河萤火' };
const SEASONS = { spring: '春日', summer: '夏日', autumn: '秋日', winter: '初雪' };
const messages = {
  letter: ['春日邮局收到了一封新的来信。', 'mailbox', '去信箱'],
  photo: ['白丝带上多了一份新的回忆。', 'ribbon', '去白丝带'],
  todo_added: ['共同手账多了一件新的待办。', 'cabin-journal', '翻开手账'],
  todo_completed: ['对方完成了一项共同待办。', 'cabin-journal', '翻开手账']
};

function sceneDescription(scene) {
  if (scene.kind === 'fireworks') return '在银河萤火里看一场烟花';
  if (scene.kind === 'meteor') return '在银河萤火里等一场流星';
  const season = scene.blizzard ? '暴风雪' : scene.snow === 'deep' ? '深雪' : SEASONS[scene.season];
  return `一起欣赏${season}的${ATMOSPHERES[scene.atmosphere]}`;
}

export function prepareGardenNotices({ store, own, partner, navigate, playScene, signal }) {
  const host = document.querySelector('#garden-notices');
  const incoming = document.querySelector('#garden-incoming');
  const outlet = document.querySelector('#garden-feedback');
  const app = document.querySelector('#app');
  const canvasUI = document.querySelector('#garden-ui');
  const sceneControls = document.querySelector('#atmosphere-switcher');
  const lifetime = 7500;
  const seen = new Set(), played = new Set(), unacknowledged = new Set(), effects = new Map();
  const playbackKey = `private-universe-v2:${own.id}:played-scenes`;
  let rows = [], clockOffset = 0, active, dismissTimer, expiryTimer, feedbackTimer, responding = false;
  try {
    for (const id of JSON.parse(sessionStorage.getItem(playbackKey) || '[]')) played.add(id);
  } catch {}

  const now = () => Date.now() + clockOffset;
  const visible = () => app.dataset.phase === 'exploring' && !document.hidden && !canvasUI.inert &&
    !sceneControls.hidden && !app.querySelector('dialog[open]');
  const button = (label, action) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'quiet-button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  };
  function feedback(text, error = false) {
    clearTimeout(feedbackTimer);
    outlet.textContent = text;
    outlet.className = text ? 'garden-toast' : '';
    outlet.dataset.error = String(error);
    if (text) feedbackTimer = setTimeout(() => { outlet.textContent = ''; outlet.className = ''; }, 6000);
  }
  function acknowledge(id) {
    if (!navigator.onLine || !unacknowledged.has(id)) return;
    unacknowledged.delete(id);
    void store.markRead(id).catch(() => unacknowledged.add(id));
  }
  function dismiss(row) {
    seen.add(row.id);
    if (row.kind !== 'scene') {
      unacknowledged.add(row.id);
      acknowledge(row.id);
    }
    pump();
  }
  function render(row) {
    const node = document.createElement('section');
    node.className = 'garden-toast';
    node.dataset.notice = row.kind;
    const copy = document.createElement('p');
    const actions = document.createElement('div');
    actions.className = 'garden-auth-actions';
    node.append(copy, actions);
    if (row.kind === 'scene') {
      copy.textContent = `${partner.display_name}邀请你${sceneDescription(row.scene)}。`;
      const decide = async accept => {
        if (responding) return;
        responding = true;
        for (const control of actions.querySelectorAll('button')) control.disabled = true;
        try {
          const changed = await store.decide(row.id, accept);
          dismiss(row);
          if (!changed) feedback('这份邀请已经过期或已处理。');
          else if (accept && row.scene.kind !== 'view') feedback('已约好，等一小会儿，夜空就会亮起来。');
        } catch (error) {
          feedback(error.message, true);
        } finally {
          responding = false;
          for (const control of actions.querySelectorAll('button')) control.disabled = false;
        }
      };
      actions.append(button('一起看', () => decide(true)), button('忽略', () => decide(false)));
    } else {
      const [text, place, label] = messages[row.kind];
      copy.textContent = text;
      actions.append(button(label, () => { if (navigate(place)) dismiss(row); }));
    }
    return node;
  }
  function pump() {
    clearTimeout(expiryTimer);
    const showing = visible();
    host.hidden = !showing;
    const eligible = rows.filter(row => row.recipient_id === own.id && row.sender_id !== own.id && !seen.has(row.id) &&
      (row.kind === 'scene' ? row.status === 'pending' && Date.parse(row.expires_at) > now() : !row.read_at && messages[row.kind]));
    const next = eligible.find(row => row.id === active?.id) || eligible.find(row => row.kind === 'scene') || eligible[0];
    if (!showing || next?.id !== active?.id) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
    if (showing && next?.id !== active?.id) {
      if (next) incoming.replaceChildren(render(next));
      else if (incoming.firstElementChild) {
        const fading = incoming.firstElementChild;
        fading.classList.add('is-dismissing');
        fading.inert = true;
        setTimeout(() => fading.remove(), 220);
      }
      active = next;
    }
    if (!showing || !next) return;
    if (next.kind === 'scene') expiryTimer = setTimeout(pump, Math.max(0, Date.parse(next.expires_at) - now()));
    else if (!dismissTimer) dismissTimer = setTimeout(() => dismiss(next), lifetime);
  }
  function scheduleEffect(row) {
    if (played.has(row.id) || effects.has(row.id)) return;
    if (row.scene.kind === 'view' && row.recipient_id !== own.id) return;
    const at = Date.parse(row.play_at);
    const isView = row.scene.kind === 'view';
    if (!Number.isFinite(at) || now() - at > (isView ? 60000 : 2200)) return;
    effects.set(row.id, setTimeout(() => {
      effects.delete(row.id);
      played.add(row.id);
      try { sessionStorage.setItem(playbackKey, JSON.stringify([...played].slice(-100))); } catch {}
      if ((!isView && now() - at > 2200) || !visible() || !playScene(row.scene)) {
        feedback('这次共赏已错过，可以再约一次。');
      } else if (isView) {
        feedback('已经来到约好的景色。');
      }
    }, Math.max(0, at - now())));
  }
  store.watch(snapshot => {
    if (!snapshot?.rows) return;
    rows = snapshot.rows;
    clockOffset = snapshot.clockOffset;
    for (const row of rows) if (row.kind === 'scene' && row.status === 'accepted') scheduleEffect(row);
    pump();
  });
  const observer = new MutationObserver(pump);
  observer.observe(app, { subtree: true, attributes: true, attributeFilter: ['data-phase', 'open', 'inert'] });
  observer.observe(sceneControls, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', pump, { signal });
  window.addEventListener('online', () => { for (const id of unacknowledged) acknowledge(id); }, { signal });
  signal.addEventListener('abort', () => {
    observer.disconnect();
    for (const timer of [dismissTimer, expiryTimer, feedbackTimer, ...effects.values()]) clearTimeout(timer);
    host.hidden = true;
  }, { once: true });
  pump();
  return { feedback };
}
