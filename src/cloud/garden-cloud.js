import { assertResult, connectSupabase, getGardenMembership, requireNetwork } from './supabase.js';
import { createGardenData } from './garden-data.js';
import { prepareGardenNotices } from '../ui/garden-notices.js';
import '../ui/garden-cloud.css';

export function prepareCloudGarden({ openingPassphrase, revealRitual, mount, captureScene, playScene, navigate, closeHelp }) {
  const $ = selector => document.querySelector(selector);
  const app = $('#app'), access = $('#garden-access');
  const emailForm = $('#garden-email-form'), codeForm = $('#garden-code-form');
  const email = $('#garden-email'), code = $('#garden-code'), seal = $('#wax-seal');
  const retry = $('#garden-retry'), switchAccount = $('#garden-return-login');
  const direct = $('#enter-direct'), feedback = $('#garden-access-status');
  const connectionLabel = $('#garden-connection');
  const sharing = $('#garden-sharing'), signOutButton = $('#garden-sign-out');
  const connection = connectSupabase();
  const life = new AbortController();
  const { signal } = life;
  let sceneLoaded = false, revealed = false, ready = false, working = false, exiting = false;
  let state = connection ? 'checking' : 'missing';
  let session, workspace, notices, loading, authSubscription;
  let activeEmail = '';

  app.dataset.cloud = '';
  seal.closest('.wax-seal-container').hidden = false;
  if (!openingPassphrase) $('#passphrase-input').hidden = true;
  seal.setAttribute('aria-controls', 'garden-access passphrase-form');

  function say(text, error = false) {
    feedback.textContent = text;
    feedback.dataset.error = String(error);
  }
  function render() {
    direct.hidden = !ready || !sceneLoaded;
    seal.disabled = !sceneLoaded;
    access.hidden = ready || (!revealed && state !== 'checking' && state !== 'missing' && state !== 'retry');
    emailForm.hidden = state !== 'email';
    codeForm.hidden = state !== 'code';
    retry.hidden = state !== 'retry';
    switchAccount.hidden = state !== 'retry' || !session;
    for (const control of access.querySelectorAll('button,input')) control.disabled = working;
    if (ready && revealed && sceneLoaded) revealRitual();
  }
  function setStatus(value) {
    connectionLabel.hidden = value === 'connected';
    connectionLabel.textContent = value === 'offline' ? '设备已断网' : value === 'connected' ? '' : '共享数据正在重新连接…';
  }
  function onSeal() {
    revealed = true;
    seal.setAttribute('aria-expanded', 'true');
    render();
    if (ready) return true;
    if (state === 'email') email.focus();
    else if (state === 'code') code.focus();
    return false;
  }
  function sceneReady() {
    sceneLoaded = true;
    render();
  }

  if (!connection) {
    say('双人花园尚未完成云端配置。请设置 Supabase 项目地址和公开浏览器密钥后重新打开。', true);
    render();
    return { onSeal, sceneReady, canEnter: () => false };
  }
  const { client } = connection;
  function reopenSignIn() {
    state = 'email';
    say('');
    render();
  }

  async function openWorkspace(nextSession) {
    if (!nextSession || exiting) return;
    session = nextSession;
    if (ready || loading) return loading;
    retry.hidden = true;
    state = 'checking';
    say('正在打开两人共用的花园…');
    render();
    loading = (async () => {
      try {
        const membership = await getGardenMembership(client, nextSession);
        if (exiting || signal.aborted) return;
        workspace = createGardenData(connection, membership, setStatus);
        if (!await workspace.start()) throw new Error('暂时无法读取共同收藏，请重新连接。');
        if (exiting || signal.aborted) return;
        mount(workspace, membership.own);
        notices = prepareGardenNotices({
          store: workspace.notices, own: membership.own, partner: membership.partner,
          navigate, playScene, signal
        });
        const profile = $('#garden-profile');
        profile.textContent = membership.own.display_name;
        profile.dataset.identity = membership.own.identity_color;
        sharing.hidden = false;
        $('#garden-journal-access').hidden = false;
        ready = true;
        state = 'ready';
        say('');
      } catch (error) {
        await workspace?.close();
        if (exiting || signal.aborted) return;
        workspace = null;
        state = 'retry';
        say(error.message || '共同空间暂时没有打开，请重试。', true);
      } finally {
        loading = null;
        if (!signal.aborted) render();
      }
    })();
    return loading;
  }
  async function restoreSession() {
    try {
      const { session: saved } = assertResult(await client.auth.getSession(), '暂时无法读取登录状态。');
      if (saved) await openWorkspace(saved);
      else reopenSignIn();
    } catch (error) {
      state = 'retry';
      say(error.message || '暂时无法连接，请重试。', true);
      render();
    }
  }
  function cleanup() {
    life.abort();
    authSubscription?.unsubscribe();
    return workspace?.close();
  }
  async function signOut() {
    if (exiting || working) return;
    signOutButton.disabled = true;
    switchAccount.disabled = true;
    exiting = true;
    try {
      assertResult(await client.auth.signOut({ scope: 'local' }), '暂时无法退出登录，请重试。');
      await cleanup();
      location.reload();
    } catch (error) {
      exiting = false;
      signOutButton.disabled = false;
      switchAccount.disabled = false;
      if (notices) { closeHelp(); notices.feedback(error.message, true); }
      else say(error.message, true);
    }
  }
  authSubscription = client.auth.onAuthStateChange((event, next) => {
    // Auth notifications run under the SDK's session lock.
    if (exiting || signal.aborted) return;
    if (event === 'SIGNED_OUT' || session && next && session.user.id !== next.user.id) {
      exiting = true;
      void Promise.resolve(cleanup()).finally(() => location.reload());
    } else if (event === 'SIGNED_IN' && next && !session && !working) {
      setTimeout(() => { if (!signal.aborted) void openWorkspace(next); }, 0);
    }
  }).data.subscription;
  window.addEventListener('pagehide', event => { if (!event.persisted) void cleanup(); }, { signal });

  async function sendCode(address) {
    if (working) return;
    working = true;
    say('正在寄送验证码…');
    render();
    try {
      requireNetwork();
      const result = await client.auth.signInWithOtp({ email: address, options: { shouldCreateUser: false } });
      assertResult(result, result.error?.status === 429 ? '发送太快了，请稍等片刻再试。' : '验证码未能发送，请核对邮箱或联系共同空间的配置者。');
      activeEmail = address;
      state = 'code';
      code.value = '';
      say(`验证码已发送到 ${address}。`);
    } catch (error) {
      say(error.message, true);
    } finally {
      working = false;
      render();
      if (state === 'code') code.focus();
    }
  }
  emailForm.addEventListener('submit', event => {
    event.preventDefault();
    void sendCode(email.value.trim());
  }, { signal });
  $('#garden-resend').addEventListener('click', () => { void sendCode(activeEmail); }, { signal });
  $('#garden-change-email').addEventListener('click', () => { reopenSignIn(); email.focus(); }, { signal });
  codeForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    working = true;
    say('正在核对验证码…');
    render();
    try {
      requireNetwork();
      const result = assertResult(await client.auth.verifyOtp({ email: activeEmail, token: code.value.trim(), type: 'email' }),
        '验证码有误或已经过期，请核对邮件或重新发送。');
      if (!result.session) throw new Error('暂未收到登录会话，请重新验证。');
      await openWorkspace(result.session);
    } catch (error) {
      say(error.message, true);
    } finally {
      working = false;
      render();
    }
  }, { signal });
  retry.addEventListener('click', () => { if (session) void openWorkspace(session); else void restoreSession(); }, { signal });
  signOutButton.addEventListener('click', signOut, { signal });
  switchAccount.addEventListener('click', signOut, { signal });
  const sceneButtons = [...sharing.querySelectorAll('[data-share-kind]')];
  for (const button of sceneButtons) button.addEventListener('click', async () => {
    if (!workspace || exiting) return;
    closeHelp();
    for (const control of sceneButtons) control.disabled = true;
    try {
      await workspace.notices.invite(captureScene(button.dataset.shareKind));
      notices.feedback('邀请已送出，等对方一起看。');
    } catch (error) {
      notices.feedback(error.message, true);
    } finally {
      for (const control of sceneButtons) control.disabled = false;
    }
  }, { signal });

  say('正在查找这台设备的登录状态…');
  render();
  void restoreSession();
  return { onSeal, sceneReady, canEnter: () => ready };
}
