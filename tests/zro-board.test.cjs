const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function board(globals) {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-board/main.js'), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/export default class (\w+)/, 'globalThis.Subject = class $1');
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(source, context);
  return new context.Subject();
}

test('drag targets account for horizontal scroll and UI zoom', () => {
  const panel = board({ settings: () => ({ zoom: 1.2 }) });
  panel.boardSize = { width: 720, height: 360 };
  panel.boardScroll = {
    offset: () => ({ x: 300, y: 0 }),
    content_size: () => ({ width: 1210, height: 300 }),
  };
  panel.drag = { id: 'card', start: { x: 0, y: 0 }, active: false, target: null };
  const event = {
    pressed_button: 'left',
    position: { x: 360, y: 120 },
    local_position: { x: 360, y: 120 },
  };
  panel.dragMove(event, { notify() {} });
  assert.equal(panel.drag.target, 'in_progress');
});

test('unchanged PR polls do not rewrite tracked cards', async () => {
  let writes = 0;
  const panel = board({
    boardConfig: async () => ({ githubPollMs: 0 }),
    changeCards: async () => { writes++; return []; },
    exec: async () => ({ code: 0, stdout: JSON.stringify({
      number: 1, url: 'https://example.invalid/pr/1', state: 'OPEN', isDraft: false,
      reviewDecision: null, statusCheckRollup: [], mergedAt: null, mergeable: 'MERGEABLE',
    }) }),
  });
  panel.cards = [{ id: 'card', repo: '/repo', branch: 'feature', stage: 'review', pr: {
    number: 1, url: 'https://example.invalid/pr/1', state: 'OPEN', isDraft: false,
    reviewDecision: null, mergedAt: null, mergeable: 'MERGEABLE', attention: false,
    detail: 'PR open', checkedAt: 0,
  } }];
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  panel.pollPrs(cx);
  await Promise.all(pending);
  assert.equal(writes, 0);
  assert.ok(panel.cards[0].pr.checkedAt > 0);
});

for (const mod of ['zro-board', 'zro-board-card']) {
  test(`${mod} skips writing unchanged cards`, async () => {
    const file = path.join(__dirname, `../config/mods/${mod}/store.js`);
    const source = fs.readFileSync(file, 'utf8').replace(/^import .*;\n/gm, '')
      .replace(/^export /gm, '');
    const previous = JSON.stringify([{ id: 'card', title: 'Project' }], null, 2) + '\n';
    let writes = 0;
    const context = vm.createContext({
      appHome: () => '/app',
      readTextFile: async name => name.endsWith('/cards.json') ? previous : null,
      writeTextFile: async () => { writes++; },
      exec: async () => ({ code: 0 }),
    });
    vm.runInContext(`${source}\nglobalThis.changeCards = changeCards;`, context);
    await context.changeCards(cards => cards);
    assert.equal(writes, 0);
  });
}
