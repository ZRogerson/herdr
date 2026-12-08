const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

function board(globals) {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-board/main.js'), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/export default class (\w+)/, 'globalThis.Subject = class $1');
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(source, context);
  return new context.Subject();
}

function boardCard(globals) {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-board-card/main.js'), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/export default class (\w+)/, 'globalThis.Subject = class $1');
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(source, context);
  return new context.Subject();
}

test('board and card editor use the shared worktree close dialog', () => {
  const opened = [];
  const card = boardCard({ props: () => ({ overlay: 'delete' }), closeOverlay() {},
    openOverlay: overlay => opened.push(overlay) });
  card.deleteCard = { id: 'card', checkout: '/repo/worktree', machine: null };
  card.confirmDelete({});
  const panel = board({ openOverlay: overlay => opened.push(overlay) });
  panel.closeCard(card.deleteCard);
  assert.equal(opened[0].mod, 'zro-worktree');
  assert.equal(opened[1].mod, 'zro-worktree');
  assert.equal(opened[0].props.action, 'remove');
  assert.equal(opened[1].props.action, 'remove');
  assert.equal(opened[0].props.cardId, 'card');
  assert.equal(opened[1].props.cardId, 'card');
});

test('archive-card preserves a note in the configured archive directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zro-card-archive-'));
  try {
    const archive = path.join(root, 'archive');
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(archive);
    fs.writeFileSync(path.join(root, 'data/zro-notes.json'), JSON.stringify({ archive_dir: archive }));
    const result = spawnSync('python3', [path.join(__dirname, '../config/mods/zro-notes/archive.py'),
      'archive-card', JSON.stringify({ title: 'Project', repo: '/repo', branch: 'feature', note: 'Useful notes.' })],
    { encoding: 'utf8', env: { ...process.env, HERDR_APP_HOME: root } });
    assert.equal(result.status, 0, result.stderr);
    const saved = fs.readFileSync(result.stdout.trim(), 'utf8');
    assert.match(saved, /# Project/);
    assert.match(saved, /Useful notes\./);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('worktree archive includes the original project note', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zro-worktree-archive-'));
  try {
    const archive = path.join(root, 'archive');
    const note = path.join(root, 'project.md');
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(archive);
    fs.writeFileSync(path.join(root, 'data/zro-notes.json'), JSON.stringify({ archive_dir: archive }));
    fs.writeFileSync(note, '# Project\n\nOriginal decisions.\n');
    const result = spawnSync('python3', [path.join(__dirname, '../config/mods/zro-notes/archive.py'),
      'archive', JSON.stringify({ repo: { name: 'project', branch: 'feature' },
        summary: '## Summary\n\nCompleted work.', note_path: note, retain_note: false })],
    { encoding: 'utf8', env: { ...process.env, HERDR_APP_HOME: root } });
    assert.equal(result.status, 0, result.stderr);
    const saved = fs.readFileSync(result.stdout.trim(), 'utf8');
    assert.match(saved, /Completed work\./);
    assert.match(saved, /## Source note\n\n# Project\n\nOriginal decisions\./);
    assert.equal(fs.readFileSync(note, 'utf8'), '# Project\n\nOriginal decisions.\n');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('card editor uses the checkout project note', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-board-card/store.js'), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const writes = [];
  const context = vm.createContext({ appHome: () => '/app',
    readTextFile: async file => file.endsWith('/projects/zr-pr-flow.md') ? '# zr-pr-flow\n' : null,
    writeTextFile: async (...args) => writes.push(args),
    exec: async () => ({ code: 0 }),
  });
  vm.runInContext(`${source}\nglobalThis.notes = { projectNotePath, cardNote, saveCardNote };`, context);
  const card = { id: 'card', title: 'PR flow', checkout: '/worktrees/zr-pr-flow' };
  assert.equal(context.notes.projectNotePath(card), '/app/mods/zro-notes/projects/zr-pr-flow.md');
  assert.equal(await context.notes.cardNote(card), '# zr-pr-flow\n');
  await context.notes.saveCardNote(card, '# zr-pr-flow\nUpdated\n');
  assert.equal(writes[0][0], '/app/mods/zro-notes/projects/zr-pr-flow.md');
});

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

test('closing from Spaces removes the matching board card', async () => {
  let stored = [{ id: 'card', checkout: '/repo/worktree', machine: null },
    { id: 'other', checkout: '/repo/other', machine: null }];
  const panel = board({ changeCards: async update => { stored = update(stored); return stored; } });
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  panel.removeCheckoutCard({ top: '/repo/worktree', on: null, boardCardId: null }, cx);
  await Promise.all(pending);
  assert.deepEqual(stored.map(card => card.id), ['other']);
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
