const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, globals) {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods', file), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/export default class (\w+)/, 'globalThis.Subject = class $1')
    .replace(/^export /gm, '');
  const context = vm.createContext({ View: class {}, ...globals });
  vm.runInContext(source, context);
  return context.Subject;
}

test('worktree note takes precedence over an empty parent project template', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-worktree/main.js'), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/export default class (\w+)/, 'class $1').replace(/^export /gm, '');
  const files = new Map([
    ['/app/data/zro-notes/projects/fabric-studio.md', '# fabric-studio\n\n## Current state\n\n## Completed\n\n## Next steps\n'],
    ['/app/data/zro-notes/projects/zr-pr-flow.md', '# zr-pr-flow\n\nCompleted handoff test.\n'],
  ]);
  const context = vm.createContext({ View: class {}, appHome: () => '/app', readTextFile: async file => files.get(file) ?? null });
  vm.runInContext(`${source}\nglobalThis.resolve = resolveWorktreeNote;`, context);
  const worktree = '/worktrees/fabric-studio/zr-pr-flow';
  assert.equal((await context.resolve(worktree)).file, '/app/data/zro-notes/projects/zr-pr-flow.md');
  files.delete('/app/data/zro-notes/projects/zr-pr-flow.md');
  assert.equal((await context.resolve(worktree)).file, '/app/data/zro-notes/projects/zr-pr-flow.md');
  files.set('/app/data/zro-notes/projects/fabric-studio.md', '# fabric-studio\n\nCompleted shared work.\n');
  assert.equal((await context.resolve(worktree)).file, '/app/data/zro-notes/projects/fabric-studio.md');
});

test('closing the final tab reviews a linked worktree, while other tabs close directly', async () => {
  const calls = [], overlays = [], pending = [];
  const space = { id: 'space', name: 'Storybook', folder: '/repo/storybook', machine: null,
    tabs: [{ id: 'tab' }] };
  let linked = true;
  const Tabs = load('zro-tabs/main.js', {
    spaces: () => [space], run: (...args) => calls.push(args), openOverlay: value => overlays.push(value),
    exec: async (_cmd, args) => ({ code: 0, stdout: args.at(-1) === '--show-toplevel'
      ? '/repo/storybook\n' : linked ? '/repo/.git\n' : '/repo/storybook/.git\n' }),
  });
  const tabs = new Tabs();
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  tabs.closeTab(space.tabs[0], cx);
  await Promise.all(pending.splice(0));
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].props.action, 'remove');
  assert.equal(calls.length, 0);

  space.tabs.push({ id: 'another' });
  tabs.closeTab(space.tabs[0], cx);
  assert.equal(calls.at(-1)[0], 'tab.close');
  space.tabs.pop();
  calls.length = 0;
  linked = false;
  tabs.closeTab(space.tabs[0], cx);
  await Promise.all(pending.splice(0));
  assert.equal(calls.at(-1)[0], 'tab.close');
  assert.equal(overlays.length, 1);
});

test('linked worktree menu offers removal without a space-close action', async () => {
  const calls = [], overlays = [], pending = [];
  const space = { id: 'space', name: 'Storybook', folder: '/repo/storybook', machine: null,
    tabs: [{ id: 'tab' }] };
  const Menu = load('zro-menu/main.js', {
    spaces: () => [space], panes: () => [], terminals: () => [],
    props: () => ({ overlay: 'menu', tab: 'space', target: { id: space.id } }),
    run: (...args) => calls.push(args), closeOverlay: () => {},
    openOverlay: value => overlays.push(value),
    exec: async (_cmd, args) => ({ code: 0, stdout: args.at(-1) === '--show-toplevel'
      ? '/repo/storybook\n' : '/repo/.git\n' }),
  });
  const menu = new Menu();
  menu.git = 'linked';
  const cx = { spawn: task => pending.push(task()), notify() {} };
  menu.choose(2, cx);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].props.action, 'remove');
  assert.equal(calls.length, 0);
  menu.choose(3, cx);
  assert.equal(calls.length, 0);
});

test('linked project menu opens the Projects editor', () => {
  const card = { id: 'project-card', title: 'Shared Project' };
  const overlays = [], calls = [];
  const Menu = load('zro-menu/main.js', {
    props: () => ({ overlay: 'menu', tab: 'space', target: { id: 'space', card } }),
    closeOverlay: () => {}, openOverlay: value => overlays.push(value),
    run: (...args) => calls.push(args),
  });
  const menu = new Menu();
  menu.git = null;
  menu.choose(0, {});
  assert.equal(overlays[0].mod, 'projects');
  assert.equal(overlays[0].props.view, 'editor');
  assert.equal(overlays[0].props.card.id, card.id);
  assert.equal(calls.length, 0);
});

test('confirmation queues removal and closes the dialog before Git runs', () => {
  const closed = [], state = {};
  const Worktree = load('zro-worktree/main.js', {
    props: () => ({ overlay: 'dialog', action: 'remove' }), closeOverlay: id => closed.push(id),
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
  });
  const worktree = new Worktree();
  worktree.repo = { linked: true, branch: 'storybook', top: '/repo/storybook', main: '/repo', name: 'repo' };
  worktree.on = null;
  worktree.archiveEnabled = false;
  worktree.processNote = false;
  worktree.summaryReady = true;
  worktree.statusSnapshot = '';
  worktree.noteSnapshot = '';
  worktree.unpushed = [];
  worktree.dirty = false;
  worktree.summary = { value: () => 'Completed Storybook work.' };
  worktree.queueRemoval({ notify() {} });
  assert.deepEqual(closed, ['dialog']);
  assert.equal(state['zro-worktree.remove-jobs'].length, 1);
  assert.equal(state['zro-worktree.remove-jobs'][0].repo.top, '/repo/storybook');
  assert.equal(state['zro-worktree.remove-jobs'][0].archive, false);
  assert.equal(state['zro-worktree.remove-jobs'][0].summary, null);
});

test('unchecked note processing skips summary generation and archive', () => {
  const closed = [], state = {};
  const Worktree = load('zro-worktree/main.js', {
    props: () => ({ overlay: 'dialog', action: 'remove' }), closeOverlay: id => closed.push(id),
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
  });
  const worktree = new Worktree();
  worktree.repo = { linked: true, branch: 'storybook', top: '/repo/storybook', main: '/repo', name: 'repo' };
  worktree.on = null;
  worktree.archiveEnabled = true;
  worktree.processNote = false;
  worktree.summarizing = true;
  worktree.summaryReady = false;
  worktree.statusSnapshot = '';
  worktree.noteSnapshot = 'changed note';
  worktree.unpushed = [];
  worktree.dirty = false;
  worktree.summary = { value: () => 'Draft still running' };
  worktree.queueRemoval({ notify() {} });
  assert.deepEqual(closed, ['dialog']);
  assert.equal(state['zro-worktree.remove-jobs'][0].archive, false);
  assert.equal(state['zro-worktree.remove-jobs'][0].summary, null);
});

test('Spaces keeps the failed checkout and reports the reason', async () => {
  const job = { id: 'job', repo: { top: '/repo/storybook', main: '/repo', branch: 'storybook' }, on: null };
  const state = { 'zro-worktree.remove-jobs': [job] }, notices = [], pending = [];
  const Spaces = load('projects/sidebar.js', {
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
    removeWorktree: async () => { throw new Error('Git refused to remove the checkout'); },
    notify: value => notices.push(value),
  });
  const panel = new Spaces();
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  panel.processRemoval(cx);
  await Promise.all(pending);
  assert.equal(state['zro-worktree.remove-jobs'].length, 0);
  assert.equal(state['zro-worktree.remove-errors'][JSON.stringify([null, '/repo/storybook'])], 'Git refused to remove the checkout');
  assert.equal(notices[0].level, 'error');
  assert.equal(state['zro-worktree.removed'], undefined);
});

test('successful project removal refreshes repo status in the Spaces panel', () => {
  const removed = { top: '/repo/storybook', main: '/repo', on: null, at: 42 };
  const repo = JSON.stringify([null, '/repo/.git']);
  const Spaces = load('projects/sidebar.js', {
    spaces: () => [], panes: () => [], checking: () => true,
    shared: key => key === 'zro-worktree.removed' ? removed : null,
  });
  const panel = new Spaces();
  panel.shown = new Set(); panel.born = {};
  panel.git = { main: { repo } };
  panel.due = () => new Set();
  let refresh;
  panel.refreshGit = keys => { refresh = [...keys]; };
  panel.checkNew({ notify() {} });
  assert.deepEqual(refresh, ['main']);
});

test('removal moves the note after Git cleanup without fs.rename', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/projects/worktree-removal.js'), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const calls = [];
  const context = vm.createContext({
    appHome: () => '/app', fs: { mkdir: async () => {} },
    panes: () => [], spaces: () => [], run: () => {},
    readTextFile: async () => 'Finished project note',
    exec: async (command, args) => {
      calls.push([command, args]);
      if (command === 'python3') return { code: 0, stdout: '' };
      if (args[0] === 'symbolic-ref') return { code: 0, stdout: 'feature/done\n' };
      if (args.includes('status')) return { code: 0, stdout: '' };
      if (args.includes('--absolute-git-dir')) return { code: 0, stdout: '/repo/.git/worktrees/done\n' };
      if (args.includes('--get-regexp')) return { code: 1, stdout: '' };
      if (args.includes('--porcelain') && args.includes('-z'))
        return { code: 0, stdout: 'worktree /repo/done\0branch refs/heads/feature/done\0\0' };
      return { code: 0, stdout: '' };
    },
  });
  vm.runInContext(`${source}\nglobalThis.remove = removeWorktree;`, context);
  await context.remove({ repo: { top: '/repo/done', main: '/repo', branch: 'feature/done' },
    on: null, archive: false, statusSnapshot: '', noteSnapshot: 'Finished project note',
    unpushed: [], dirty: false, noteFile: '/app/data/zro-notes/projects/done.md' });
  const move = calls.find(([command]) => command === 'python3');
  assert.equal(move[1][2], '/app/data/zro-notes/projects/done.md');
  assert.match(move[1][3], /\/projects\/\.trash\/done-\d+\.md$/);
});
