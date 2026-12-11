const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

function moduleSource(name) {
  return fs.readFileSync(path.join(__dirname, `../config/mods/${name}`), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace(/^export function /gm, 'function ')
    .replace(/export default class (\w+)/, 'globalThis.Subject = class $1');
}

function projects(globals = {}) {
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(moduleSource('projects/board.js'), context);
  return { panel: new context.Subject(), projectCards: context.projectCards,
    observedAgents: context.observedAgents,
    sortCardsByRecentActivity: context.sortCardsByRecentActivity,
    hiddenAgentAttentionCount: context.hiddenAgentAttentionCount,
    cardNeedsAttention: context.cardNeedsAttention };
}

function editor(globals = {}) {
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(moduleSource('projects/editor.js'), context);
  return new context.Subject();
}

function uiState(mod, values) {
  const source = moduleSource(`${mod}/ui-state.js`).replace(/^export /gm, '');
  const context = vm.createContext({
    shared: key => values[key],
    setShared: (key, value) => { values[key] = value; },
  });
  vm.runInContext(`${source}\nglobalThis.api = { cardFolded, toggleCardFold,
    attentionAcknowledged, acknowledgeAttention };`, context);
  return context.api;
}

test('Projects mod routes board, sidebar, and editor copies by view props', () => {
  for (const view of [undefined, 'sidebar', 'editor']) {
    const names = [];
    const make = name => class {
      init() { names.push(`${name}:init`); }
      render() { names.push(`${name}:render`); return name; }
    };
    const context = vm.createContext({ View: class {},
      props: () => ({ view }), Board: make('board'), Sidebar: make('sidebar'), Editor: make('editor') });
    vm.runInContext(moduleSource('projects/main.js'), context);
    const instance = new context.Subject();
    instance.init({}, {});
    assert.equal(instance.render(), view ?? 'board');
    assert.deepEqual(names, [`${view ?? 'board'}:init`, `${view ?? 'board'}:render`]);
  }
});

test('Projects board and sidebar share card folds and agent attention acknowledgement', () => {
  const values = { 'zro.spaces.folded': { space1: true } };
  const board = uiState('projects', values);
  const sidebar = uiState('projects', values);
  const card = { id: 'card1', spaceId: 'space1' };
  assert.equal(board.cardFolded(card), true);
  sidebar.toggleCardFold(card);
  assert.equal(board.cardFolded(card), false);
  board.toggleCardFold(card);
  assert.equal(sidebar.cardFolded(card), true);

  const agent = { address: 'terminal1', status: 'blocked', since: 123 };
  assert.equal(board.attentionAcknowledged(agent), false);
  sidebar.acknowledgeAttention(agent);
  assert.equal(board.attentionAcknowledged(agent), true);
  assert.equal(sidebar.attentionAcknowledged({ ...agent, since: 124 }), false);
});

test('Projects links saved cards to spaces and includes unmatched spaces', () => {
  const { projectCards } = projects();
  const spaces = [
    { id: 's1', name: 'Migration', machine: null, folder: '/work/migration', status: 'blocked', tabs: [{ id: 't1' }] },
    { id: 's2', name: 'Herdr', machine: null, folder: '/work/herdr', status: 'working', tabs: [] },
  ];
  const cards = [{ id: 'c1', title: 'Migrate avatars', checkout: '/work/migration', machine: null, stage: 'review' }];
  const result = projectCards(cards, spaces, [{ tab: 't1', cwd: '/work/migration' }]);
  assert.equal(result.length, 2);
  assert.equal(result[0].spaceId, 's1');
  assert.equal(result[0].spaceStatus, 'blocked');
  assert.equal(result[1].spaceId, 's2');
  assert.equal(result[1].stage, 'in_progress');
});

test('cards in each column sort by card edits and agent activity', () => {
  const { sortCardsByRecentActivity } = projects();
  const cards = [
    { id: 'older', spaceId: 's1', stage: 'in_progress', pr: { checkedAt: 9999 } },
    { id: 'edited', updatedAt: 300, stage: 'in_progress' },
    { id: 'agent', spaceId: 's2', stage: 'in_progress' },
    { id: 'unknown', spaceId: 's3', stage: 'in_progress' },
  ];
  const agents = [
    { space: 's1', since: 100, seq: 1 },
    { space: 's2', since: 200, seq: 3 },
    { space: 's3', since: null, seq: 9 },
  ];
  assert.deepEqual(Array.from(sortCardsByRecentActivity(cards, agents), card => card.id),
    ['edited', 'agent', 'older', 'unknown']);
  assert.deepEqual(cards.map(card => card.id), ['older', 'edited', 'agent', 'unknown']);
});

test('an agent exit moves its project to the top without leaving an agent row', () => {
  const { panel, observedAgents, sortCardsByRecentActivity } = projects({
    renderKanbanCard: state => state,
    cardFolded: () => false,
  });
  const seen = new Map();
  const live = { address: 't1', space: 's1', status: 'working', since: 100 };
  observedAgents(seen, [live]);
  const departed = observedAgents(seen, []);
  assert.equal(departed[0].status, 'dead');
  assert.ok(departed[0].since > 100);
  const cards = [{ id: 'edited', updatedAt: 300 }, { id: 'departed', spaceId: 's1' }];
  assert.equal(sortCardsByRecentActivity(cards, departed)[0].id, 'departed');
  panel.renderAgent = agent => agent.address;
  assert.deepEqual(Array.from(panel.renderCard(cards[1], {}, false, false, [live], {}).agentRows), ['t1']);
  assert.deepEqual(Array.from(panel.renderCard(cards[1], {}, false, false, departed, {}).agentRows), []);
  assert.equal(observedAgents(seen, [])[0].since, departed[0].since);
});

test('folded card and column attention counts include Done and Blocked agents', () => {
  const { hiddenAgentAttentionCount, cardNeedsAttention } = projects();
  const card = { id: 'c1', spaceId: 's1', stage: 'in_progress' };
  const agents = [
    { space: 's1', status: 'done' },
    { space: 's1', status: 'blocked' },
    { space: 's1', status: 'idle' },
    { space: 's2', status: 'done' },
  ];
  assert.equal(hiddenAgentAttentionCount(card, agents), 2);
  assert.equal(cardNeedsAttention(card, agents), true);
  assert.equal(hiddenAgentAttentionCount({ ...card, spaceStatus: 'done' }, []), 1);
  assert.equal(cardNeedsAttention({ id: 'c2', pr: { attention: true } }, []), true);
  assert.equal(cardNeedsAttention({ id: 'c3', spaceId: 's3' }, agents), false);
});

test('collapsed Projects columns skip offscreen cards and keep attention counts', () => {
  const { panel } = projects({ renderKanbanColumn: state => state });
  panel.position = 'collapsed';
  const cards = [
    { id: 'needs-review', stage: 'review', pr: { attention: true } },
    { id: 'quiet', stage: 'review' },
  ];
  const column = panel.renderColumn('review', cards, [], true, true, {});
  assert.equal(column.collapsed, true);
  assert.equal(column.cardCount, 2);
  assert.equal(column.attentionCount, 1);
  assert.deepEqual(Array.from(column.cards), []);
});

test('Projects saves a stage change for a previously unmatched space', async () => {
  let stored = [];
  const events = [];
  const { panel } = projects({
    spaces: () => [{ id: 's1', name: 'Herdr', machine: null, folder: '/work/herdr', tabs: [] }],
    panes: () => [],
    changeCards: async change => { stored = change(stored); return stored; },
    setShared: (...args) => events.push(args),
  });
  panel.cards = [];
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  panel.change('space-s1', card => ({ ...card, stage: 'review' }), cx);
  await Promise.all(pending);
  assert.equal(stored[0].stage, 'review');
  assert.equal(stored[0].spaceId, 's1');
  assert.equal(events[0][0], 'projects.changed');
});

test('dragging a project card into another column persists its stage', async () => {
  let stored = [{ id: 'card', title: 'Move me', stage: 'backlog' }];
  const { panel } = projects({
    spaces: () => [], panes: () => [],
    changeCards: async change => { stored = change(stored); return stored; },
    setShared() {},
  });
  panel.cards = stored;
  panel.columnBounds = {};
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {}, stop_propagation() {} };
  const card = stored[0];
  panel.startCardDrag(card, null, cx);
  panel.trackColumn('review', { bounds: { x: 100, y: 40, width: 200, height: 300 },
    position: { x: 150, y: 80 }, pressed_button: 'left' }, cx);
  assert.equal(panel.dragOver, 'review');
  panel.finishCardDrag({ x: 150, y: 80 }, cx);
  await Promise.all(pending);
  assert.equal(stored[0].stage, 'review');
  assert.equal(panel.draggedCard, null);

  panel.startCardDrag(stored[0], null, cx);
  panel.finishCardDrag({ x: 10, y: 10 }, cx);
  assert.equal(pending.length, 1);
});

test('dragging renders a separate card preview at the pointer', () => {
  const preview = {};
  const element = { id() { return this; }, absolute() { return this; }, left(x) { preview.x = x; return this; },
    top(y) { preview.y = y; return this; }, w(width) { preview.width = width; return this; },
    opacity() { return this; }, child(value) { preview.child = value; return this; } };
  const { panel } = projects({
    div: () => element,
    renderKanbanCard: state => { preview.card = state; return 'card-preview'; },
    renderAgentBar: () => 'agent-preview',
    columnColors: () => ({ stageTone: 'green' }),
    cardFolded: () => false,
    attentionAcknowledged: () => false,
    shared: () => ({}),
  });
  panel.draggedCard = { id: 'card', title: 'Move me', stage: 'review', spaceId: 's1' };
  panel.dragPointer = { x: 80, y: 50 };
  panel.panelWidth = 500;
  panel.cardWidths = { card: 240 };
  panel.usage = {};
  panel.faceFrame = 0;
  panel.workingSet = 0;
  const ghost = panel.renderDragGhost([{ address: 'a1', space: 's1', status: 'working' }], false, false, {});
  assert.equal(ghost, element);
  assert.equal(preview.width, 240);
  assert.equal(preview.x, 92);
  assert.equal(preview.y, 62);
  assert.equal(preview.card.card.id, 'drag-preview-card');
  assert.equal(preview.card.agentRows.length, 1);
  assert.equal(preview.child, 'card-preview');
});

test('worktree removal removes the matching project record', async () => {
  let stored = [{ id: 'card', checkout: '/repo/worktree', machine: null },
    { id: 'other', checkout: '/repo/other', machine: null }];
  const { panel } = projects({ changeCards: async update => { stored = update(stored); return stored; },
    setShared() {} });
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  panel.removeCheckoutCard({ top: '/repo/worktree', on: null }, cx);
  await Promise.all(pending);
  assert.deepEqual(stored.map(card => card.id), ['other']);
});

test('unchanged PR polls do not rewrite project records', async () => {
  let writes = 0;
  let redraws = 0;
  const { panel } = projects({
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
  panel.lastPrChecks = new Map();
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() { redraws++; } };
  panel.pollPrs(cx);
  await Promise.all(pending);
  assert.equal(writes, 0);
  assert.equal(redraws, 0);
  assert.ok(panel.lastPrChecks.get('card') > 0);
});

test('selecting a project only focuses an available checkout', async () => {
  const commands = [];
  const pending = [];
  let redraws = 0;
  let checkoutExists = false;
  const { panel } = projects({
    panes: () => [], spaces: () => [],
    exec: async () => ({ code: checkoutExists ? 0 : 1 }),
    run: (...args) => commands.push(args),
  });
  const card = { id: 'missing', title: 'Project', checkout: '/missing/project', machine: null };
  const cx = { spawn: task => pending.push(task()), notify: () => { redraws++; } };
  panel.select(card, cx);
  await Promise.all(pending);
  assert.deepEqual(commands, []);
  assert.equal(panel.message, 'Checkout no longer exists for Project.');
  assert.equal(redraws, 1);

  checkoutExists = true;
  panel.select(card, cx);
  await Promise.all(pending);
  assert.equal(commands.length, 1);
  assert.equal(commands[0][0], 'space.new');
  assert.equal(commands[0][1].folder, card.checkout);

  panel.select({ ...card, spaceId: 'live-space' }, cx);
  assert.equal(commands[1][0], 'space.select');
  assert.equal(commands[1][1].id, 'live-space');

  panel.select({ id: 'idea' }, cx);
  assert.equal(commands.length, 2);
});

test('the project editor uses the checkout project note', async () => {
  const source = moduleSource('projects/store.js').replace(/^export /gm, '');
  const writes = [];
  const context = vm.createContext({ appHome: () => '/app',
    readTextFile: async file => file.endsWith('/projects/zr-pr-flow.md') ? '# zr-pr-flow\n' : null,
    writeTextFile: async (...args) => writes.push(args), exec: async () => ({ code: 0 }),
  });
  vm.runInContext(`${source}\nglobalThis.notes = { projectNotePath, cardNote, saveCardNote };`, context);
  const card = { id: 'card', title: 'PR flow', checkout: '/worktrees/zr-pr-flow' };
  assert.equal(context.notes.projectNotePath(card), '/app/data/zro-notes/projects/zr-pr-flow.md');
  assert.equal(await context.notes.cardNote(card), '# zr-pr-flow\n');
  await context.notes.saveCardNote(card, '# zr-pr-flow\nUpdated\n');
  assert.equal(writes[0][0], '/app/data/zro-notes/projects/zr-pr-flow.md');
  const space = { id: 'space-spabc123', spaceId: 'spabc123', title: 'Name Me' };
  assert.equal(context.notes.projectNotePath(space), '/app/data/zro-notes/projects/space-spabc123.md');
  assert.equal(context.notes.projectNotePath({ ...space, title: 'Notion' }),
    '/app/data/zro-notes/projects/space-spabc123.md');
});

test('editing an unsaved space creates a linked project card', async () => {
  let stored = [];
  const idea = editor({
    changeCards: async change => { stored = change(stored); return stored; },
    saveCardNote: async () => {},
    setShared: () => {},
  });
  idea.card = { id: 'space-s1', spaceId: 's1', stage: 'in_progress', fromSpace: true };
  idea.id = idea.card.id;
  idea.repos = [{ folder: '/repo', machine: null }];
  idea.repoIndex = 0;
  idea.title = { value: () => 'Project' };
  idea.branch = { value: () => 'main' };
  idea.notes = { value: () => 'Details' };
  idea.loadingNotes = false;
  idea.lastSaved = null;
  idea.revision = 0;
  idea.queue = Promise.resolve();
  assert.equal(idea.editable(), true);
  assert.equal(await idea.persist(), true);
  assert.equal(stored[0].spaceId, 's1');
  assert.equal(stored[0].stage, 'in_progress');
  assert.equal(stored[0].repo, '/repo');
});

test('the project editor closes checkouts through the worktree dialog', () => {
  const opened = [];
  const card = editor({ props: () => ({ overlay: 'delete' }), closeOverlay() {},
    openOverlay: overlay => opened.push(overlay) });
  card.deleteCard = { id: 'card', checkout: '/repo/worktree', machine: null };
  card.confirmDelete({});
  assert.equal(opened[0].mod, 'zro-worktree');
  assert.equal(opened[0].props.cardId, 'card');
});

test('Close routes checkout and non-checkout cards to their archive flows', () => {
  const opened = [];
  const context = vm.createContext({ openOverlay: overlay => opened.push(overlay) });
  vm.runInContext(moduleSource('projects/close.js'), context);
  context.openProjectClose({ id: 'worktree', checkout: '/repo/worktree' });
  context.openProjectClose({ id: 'idea', title: 'Idea' });
  assert.equal(opened[0].mod, 'zro-worktree');
  assert.equal(opened[0].props.action, 'remove');
  assert.equal(opened[1].mod, 'projects');
  assert.equal(opened[1].props.deleteCard.id, 'idea');
});

test('closing an unsaved space card removes its space after the archive choice', async () => {
  const commands = [];
  const pending = [];
  const card = editor({
    props: () => ({ overlay: 'close-dialog' }),
    run: (...args) => commands.push(args),
    changeCards: () => { throw new Error('Unsaved space must not edit saved cards'); },
    trashCardNote: async () => {},
    setShared: () => {},
    closeOverlay: () => {},
  });
  card.deleteCard = { id: 'space-s1', title: 'Space', spaceId: 's1', fromSpace: true };
  card.deleteArchive = false;
  card.confirmDelete({ spawn: task => pending.push(task()), notify: () => {} });
  await Promise.all(pending);
  assert.equal(card.error, undefined);
  assert.equal(commands.length, 1);
  assert.equal(commands[0][0], 'space.close');
  assert.equal(commands[0][1].id, 's1');
  assert.equal(commands[0][1].confirmed, true);
});

test('archiving a project card preserves its note', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-archive-'));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-worktree-archive-'));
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

for (const mod of ['projects']) {
  test(`${mod} skips writing unchanged cards`, async () => {
    const source = moduleSource(`${mod}/store.js`).replace(/^export /gm, '');
    const previous = JSON.stringify([{ id: 'card', title: 'Project' }], null, 2) + '\n';
    let writes = 0;
    const context = vm.createContext({ appHome: () => '/app',
      readTextFile: async name => name.endsWith('/cards.json') ? previous : null,
      writeTextFile: async () => { writes++; }, exec: async () => ({ code: 0 }),
    });
    vm.runInContext(`${source}\nglobalThis.changeCards = changeCards;`, context);
    await context.changeCards(cards => cards);
    assert.equal(writes, 0);
  });
}
