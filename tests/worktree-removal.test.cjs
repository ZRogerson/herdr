const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function removal(failRemove = false, archive = false, note = null) {
  const commands = [], events = [], archives = [], moved = [], actions = [];
  const source = fs.readFileSync(path.join(__dirname, '../config/mods/zro-spaces/worktree-removal.js'), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const context = vm.createContext({
    appHome: () => '/app',
    fs: { mkdir: async () => {}, rename: async (...args) => { moved.push(args); actions.push('trash'); } },
    readTextFile: async () => note,
    panes: () => [],
    spaces: () => [{ id: 'storybook-space', folder: '/repo/storybook', machine: null, tabs: [] }],
    run: (...args) => events.push(args),
    exec: async (cmd, args) => {
      if (cmd === 'python3') {
        if (args[0] === '-c') {
          moved.push([args[2], args[3]]);
          actions.push('trash');
          return { code: 0, stdout: '' };
        }
        archives.push(args);
        actions.push('archive');
        return { code: 0, stdout: '/local/archive.md' };
      }
      assert.equal(cmd, 'git');
      commands.push(args);
      const text = args.join(' ');
      if (text.includes('symbolic-ref')) return { code: 0, stdout: 'feature/storybook\n' };
      if (text.includes('status --porcelain')) return { code: 0, stdout: '' };
      if (text.includes('--absolute-git-dir')) return { code: 0, stdout: '/repo/.git/worktrees/storybook\n' };
      if (text.includes('config --file')) return { code: 1, stdout: '', stderr: '' };
      if (text.includes('worktree list')) return { code: 0, stdout: 'worktree /repo\0\0worktree /repo/storybook\0branch refs/heads/feature/storybook\0\0' };
      if (text.includes('worktree remove')) {
        actions.push('worktree');
        return failRemove
          ? { code: 1, stdout: '', stderr: 'worktree is locked' }
          : { code: 0, stdout: '' };
      }
      if (text.includes('branch -D')) return { code: 0, stdout: '' };
      throw new Error(`Unexpected Git command: ${text}`);
    },
  });
  vm.runInContext(`${source}\nglobalThis.subject = removeWorktree;`, context);
  const job = {
    repo: { top: '/repo/storybook', main: '/repo', name: 'repo', branch: 'feature/storybook' },
    on: null, archive, summary: 'Completed Storybook work.', statusSnapshot: '', noteSnapshot: note?.trim() ?? '',
    unpushed: [], dirty: false,
  };
  return { removeWorktree: context.subject, job, commands, events, archives, moved, actions };
}

test('removal without a local archive hook closes the space and never archives notes', async () => {
  const work = removal();
  await work.removeWorktree(work.job);
  assert.equal(work.events[0][0], 'space.close');
  assert.equal(work.events[0][1].id, 'storybook-space');
  assert.equal(work.archives.length, 0);
  assert.equal(work.moved.length, 0);
  assert.deepEqual(work.commands.filter(args => ['worktree', 'branch', 'push'].includes(args[0])).map(args => args[0]), ['worktree', 'worktree', 'branch']);
  assert.equal(work.commands.some(args => args[0] === 'push' || args.includes('--delete')), false);
});

test('a configured local archive hook receives the reviewed summary', async () => {
  const work = removal(false, true, '# Storybook\nCompleted work.');
  await work.removeWorktree(work.job);
  assert.equal(work.archives.length, 1);
  assert.equal(work.archives[0][0], '/app/mods/zro-notes/archive.py');
  assert.equal(work.archives[0][1], 'archive');
  assert.equal(JSON.parse(work.archives[0][2]).summary, 'Completed Storybook work.');
  assert.match(JSON.parse(work.archives[0][2]).note_path, /projects\/storybook\.md$/);
  assert.deepEqual(work.actions, ['archive', 'worktree', 'trash']);
  assert.match(work.moved[0][1], /projects\/\.trash\/storybook-\d+\.md$/);
});

test('discard removes the worktree and moves its project note to local trash', async () => {
  const work = removal(false, false, '# Storybook\nUnfinished notes.');
  await work.removeWorktree(work.job);
  assert.deepEqual(work.actions, ['worktree', 'trash']);
  assert.equal(work.archives.length, 0);
});

test('a shared project note stays available to sibling worktrees', async () => {
  const work = removal(false, true, '# Shared project\nCompleted phase.');
  work.job.noteShared = true;
  await work.removeWorktree(work.job);
  assert.deepEqual(work.actions, ['archive', 'worktree']);
  assert.equal(JSON.parse(work.archives[0][2]).retain_note, true);
});

test('failed Git removal keeps the space and local branch', async () => {
  const work = removal(true);
  await assert.rejects(work.removeWorktree(work.job), /worktree is locked/);
  assert.equal(work.events.length, 0);
  assert.equal(work.commands.some(args => args[0] === 'branch' && args[1] === '-D'), false);
});

test('discard also stops when the project note changed after review', async () => {
  const work = removal();
  work.job.noteSnapshot = 'previous content';
  await assert.rejects(work.removeWorktree(work.job), /note changed since review/);
  assert.equal(work.archives.length, 0);
  assert.equal(work.actions.length, 0);
});
