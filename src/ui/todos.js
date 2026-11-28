export function prepareTodos(store) {
  const find = id => document.getElementById(id);
  const panel = find('shared-journal'), form = find('garden-todo-form'), input = find('garden-todo-text');
  const submit = form.querySelector('[type=submit]'), cancel = find('garden-todo-cancel');
  const list = find('garden-todo-list'), feedback = find('garden-todo-feedback');
  let rows = [], editing = null, busy = false, requestId = null;

  function say(text, error = false) {
    feedback.textContent = text;
    feedback.dataset.error = String(error);
  }
  function reset() {
    editing = null;
    requestId = null;
    form.reset();
    submit.textContent = '添一件';
    cancel.hidden = true;
  }
  function setBusy(value) {
    busy = value;
    panel.setAttribute('aria-busy', String(value));
    for (const control of panel.querySelectorAll('button,input')) control.disabled = value;
  }
  async function commit(action, message) {
    if (busy) return;
    setBusy(true);
    say('正在保存…');
    try {
      await action();
      say(message);
      return true;
    } catch (error) {
      say(error.message || '待办暂时无法保存，请重试。', true);
    } finally {
      setBusy(false);
    }
  }
  const button = (text, action) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'editor-secondary';
    node.textContent = text;
    node.addEventListener('click', action);
    return node;
  };
  function render() {
    list.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.className = 'garden-todo-empty';
      empty.textContent = '今天的共同手账还留着空白。';
      list.append(empty);
      return;
    }
    for (const row of rows) {
      const item = document.createElement('li');
      item.dataset.completed = String(row.completed);
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = row.completed;
      const text = document.createElement('span');
      text.textContent = row.content;
      label.append(check, text);
      const actions = document.createElement('div');
      const edit = button('编辑', () => {
        editing = row.id;
        requestId = null;
        input.value = row.content;
        submit.textContent = '保存';
        cancel.hidden = false;
        say('');
        input.focus();
      });
      edit.setAttribute('aria-label', `编辑待办 ${row.content}`);
      const remove = button('移除', () => {
        const confirm = button('确认', async () => {
          if (await commit(() => store.remove(row.id), '已从共同手账移除。') && editing === row.id) reset();
        });
        actions.replaceChildren(confirm, button('保留', () => actions.replaceChildren(edit, remove)));
        confirm.focus();
      });
      remove.setAttribute('aria-label', `移除待办 ${row.content}`);
      actions.append(edit, remove);
      check.addEventListener('change', () => {
        const next = check.checked;
        check.checked = row.completed;
        void commit(() => store.complete(row.id, next), next ? '这件事已经完成。' : '这件事已重新列入待办。');
      });
      item.append(label, actions);
      list.append(item);
    }
    if (busy) setBusy(true);
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!editing && !requestId) requestId = crypto.randomUUID();
    if (await commit(async () => {
      try {
        await store.save(editing, input.value, requestId);
      } catch (error) {
        if (error.cause?.code === '409') requestId = null;
        throw error;
      }
    }, editing ? '待办已更新。' : '已记在共同手账上。')) {
      reset();
      input.focus();
    }
  });
  cancel.addEventListener('click', () => { reset(); say(''); input.focus(); });
  store.watch(next => { rows = next; render(); });
  panel.hidden = false;
  find('local-journal-entry').hidden = true;
}
