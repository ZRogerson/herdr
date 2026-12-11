const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('project note follows its space through rename and removal', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'project-space-notes-'));
  try {
    const source = await fs.readFile(path.join(__dirname, '../config/mods/projects/space-notes.js'), 'utf8');
    const code = source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const context = vm.createContext({
      fs, Date, appHome: () => root,
      exec: async (_command, args) => {
        await fs.rename(args[2], args[3]);
        return { code: 0 };
      },
      readTextFile: file => fs.readFile(file, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }),
      writeTextFile: async (file, text, expected) => {
        const old = await fs.readFile(file, 'utf8').catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        assert.equal(old, expected);
        await fs.writeFile(file, text, { flag: expected === null ? 'wx' : 'w' });
      },
    });
    vm.runInContext(`${code}\nglobalThis.notes = { createSpaceNote, renameSpaceNote, trashSpaceNote };`, context);
    const notes = context.notes;
    const first = path.join(root, 'data/zro-notes/projects/space-spone.md');
    const second = path.join(root, 'data/zro-notes/projects/space-sptwo.md');
    await notes.createSpaceNote('spone', 'Name Me');
    await notes.createSpaceNote('sptwo', 'Name Me');
    await fs.appendFile(first, '\nA decision to keep.\n');
    await notes.renameSpaceNote('spone', 'Name Me', 'Notion');
    assert.match(await fs.readFile(first, 'utf8'), /^# Notion\n[\s\S]*A decision to keep\.\n$/);
    assert.match(await fs.readFile(second, 'utf8'), /^# Name Me\n/);
    await notes.trashSpaceNote('spone');
    await assert.rejects(fs.stat(first), { code: 'ENOENT' });
    const trash = await fs.readdir(path.join(root, 'data/zro-notes/projects/.trash'));
    assert.equal(trash.length, 1);
    assert.match(await fs.readFile(path.join(root, 'data/zro-notes/projects/.trash', trash[0]), 'utf8'), /A decision to keep/);
    assert.match(await fs.readFile(second, 'utf8'), /^# Name Me\n/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('sidebar creates, renames, and removes notes as spaces change', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'project-space-lifecycle-'));
  try {
    const source = await fs.readFile(path.join(__dirname, '../config/mods/projects/sidebar.js'), 'utf8');
    const code = source.replace(/^import .*;\n/gm, '')
      .replace('export default class Spaces', 'class Spaces').replace(/^export /gm, '');
    const calls = [];
    const context = vm.createContext({
      View: class {}, fs: { exists: async file => fs.stat(file).then(() => true, () => false) },
      checking: () => false, panes: () => [],
      createSpaceNote: async (...args) => calls.push(['create', ...args]),
      renameSpaceNote: async (...args) => calls.push(['rename', ...args]),
      trashSpaceNote: async (...args) => calls.push(['trash', ...args]),
      localStorage: { setItem() {} }, notify: error => { throw new Error(error.body); },
    });
    vm.runInContext(`${code}\nglobalThis.Sidebar = Spaces;`, context);
    const panel = Object.create(context.Sidebar.prototype);
    panel.spaceNotes = new Map();
    const pending = [];
    const cx = { spawn: task => pending.push(task(cx)), notify() {} };
    const project = { id: 'spone', name: 'Name Me', folder: root, machine: null };
    const sync = async spaces => {
      panel.syncSpaceNotes(cx, spaces);
      await Promise.all(pending.splice(0));
    };
    await sync([project]);
    await sync([{ ...project, name: 'Notion' }]);
    await sync([]);
    assert.deepEqual(calls, [
      ['create', 'spone', 'Name Me'],
      ['create', 'spone', 'Notion'], ['rename', 'spone', 'Name Me', 'Notion'],
      ['trash', 'spone'],
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
