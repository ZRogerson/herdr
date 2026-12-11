const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

async function load(app) {
  const source = await fs.readFile(path.join(__dirname, '../config/mods/zro-notes/store.js'), 'utf8');
  const code = source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const context = vm.createContext({
    fs, path, appHome: () => app,
    readTextFile: async file => fs.readFile(file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }),
    writeTextFile: async (file, content, expected) => {
      assert.equal(expected, null);
      await fs.writeFile(file, content, { flag: 'wx' });
    },
  });
  vm.runInContext(`${code}\nglobalThis.subject = { createProjectNote, createSpaceNote, projectNotePath, spaceNotePath, legacyNotePath };`, context);
  return context.subject;
}

test('ordinary project folder gets one named note seeded from child worktrees', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zro-notes-'));
  try {
    const project = path.join(root, 'LG and Core');
    const lg = path.join(project, 'LG');
    const core = path.join(project, 'Core');
    await fs.mkdir(lg, { recursive: true });
    await fs.mkdir(core);
    await fs.writeFile(path.join(lg, '.git'), 'gitdir: elsewhere');
    await fs.writeFile(path.join(core, '.git'), 'gitdir: elsewhere');
    const notes = await load(root);
    const legacy = notes.legacyNotePath(lg);
    await fs.mkdir(path.dirname(legacy), { recursive: true });
    await fs.writeFile(legacy, 'LG progress\n');
    const file = await notes.createProjectNote(project);
    assert.equal(file, path.join(root, 'data/zro-notes/projects/LG-and-Core.md'));
    assert.equal(file, notes.projectNotePath(project));
    const body = await fs.readFile(file, 'utf8');
    assert.match(body, /## LG\n\nLG progress/);
    assert.equal(await fs.readFile(legacy, 'utf8'), 'LG progress\n');
    assert.equal(await notes.createProjectNote(project), file);
    assert.equal(await fs.readFile(file, 'utf8'), body);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('named spaces in the same folder have separate notes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zro-notes-spaces-'));
  try {
    const notes = await load(root);
    const first = await notes.createSpaceNote('spabc123', 'Notion');
    const second = await notes.createSpaceNote('spdef456', 'Another project');
    assert.notEqual(first, second);
    assert.equal(await fs.readFile(first, 'utf8'), '# Notion\n\n## Current state\n\n## Completed\n\n## Next steps\n');
    assert.match(await fs.readFile(second, 'utf8'), /^# Another project\n/);
    assert.equal(await notes.createSpaceNote('spabc123', 'Renamed'), first);
    assert.match(await fs.readFile(first, 'utf8'), /^# Notion\n/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('existing note is copied out of the mod folder before editing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zro-notes-migrate-'));
  try {
    const project = path.join(root, 'Existing');
    await fs.mkdir(project);
    const previous = path.join(root, 'mods/zro-notes/projects/Existing.md');
    await fs.mkdir(path.dirname(previous), { recursive: true });
    await fs.writeFile(previous, 'User notes\n');
    const notes = await load(root);
    const file = await notes.createProjectNote(project);
    assert.equal(await fs.readFile(file, 'utf8'), 'User notes\n');
    assert.equal(await fs.readFile(previous, 'utf8'), 'User notes\n');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
