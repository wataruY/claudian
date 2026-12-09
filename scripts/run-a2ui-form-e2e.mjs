#!/usr/bin/env node
/* global Buffer, fetch, WebSocket */
// End-to-end checks of the A2UI inline form in a real Obsidian on Linux.
// Builds the plugin, installs it into a throwaway vault with an isolated Obsidian config,
// launches Obsidian under Xvfb with X11 forced and remote debugging on, drives the form with
// real CDP input events, writes screenshots, and removes everything it created.
//
//   node scripts/run-a2ui-form-e2e.mjs [--no-build] [--keep] [--port 9339] [--artifacts DIR]
//
// Needs `obsidian` and `xvfb-run` on PATH. Never touches ~/.config/obsidian or an existing vault.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const PORT = Number(option('--port', '9339'));
const ARTIFACTS = path.resolve(option('--artifacts', path.join(ROOT, '.context/local/a2ui-e2e', new Date().toISOString().replace(/[:.]/g, '-'))));


function png(rgb) {
  const size = 160;
  const raw = Buffer.concat(Array.from({ length: size }, () => Buffer.from([0, ...Array(size).fill(rgb).flat()])));
  const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function createVault(dir, pluginId) {
  const write = (rel, data) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), data); };
  write('images/red.png', png([220, 60, 60]));
  write('images/blue.png', png([60, 90, 220]));
  write('notes/Design A.md', '# Design A\n\n## Pros\n\nFast to build.\n');
  write('notes/Huge.md', `# Huge\n\n${Array.from({ length: 200 }, (_, i) => `## Section ${i}\n\n${'Long line of body text. '.repeat(20)}\n`).join('\n')}`);
  [['paseo', 'agent-memory'], ['agent-memory', 'agent-harness'], ['beads', 'idea'], ['Obsidian', 'idea'], ['paseo', 'daily']]
    .forEach((tags, i) => write(`notes/Tagged ${i}.md`, `# Tagged ${i}\n\n${tags.map(t => `#${t}`).join(' ')}\n`));
  write('.obsidian/app.json', JSON.stringify({ safeMode: false }));
  write('.obsidian/community-plugins.json', JSON.stringify([pluginId]));
  for (const file of ['main.js', 'manifest.json', 'styles.css']) {
    mkdirSync(path.join(dir, '.obsidian/plugins', pluginId), { recursive: true });
    copyFileSync(path.join(ROOT, file), path.join(dir, '.obsidian/plugins', pluginId, file));
  }
}


class Page {
  static async connect(timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        const main = pages.find(p => p.type === 'page' && p.url.startsWith('app://obsidian.md/index.html'));
        if (main) return await new Page(main.webSocketDebuggerUrl).open();
      } catch { /* not up yet */ }
      await delay(500);
    }
    throw new Error(`No Obsidian page on port ${PORT}`);
  }
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  open() {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = event => { const m = JSON.parse(event.data); this.pending.get(m.id)?.(m); this.pending.delete(m.id); };
    return new Promise((resolve, reject) => { this.ws.onopen = () => resolve(this); this.ws.onerror = reject; });
  }
  send(method, params = {}) {
    return new Promise(resolve => { const id = ++this.id; this.pending.set(id, resolve); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const { result } = await this.send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async until(expression, what, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) { if (await this.eval(`return !!(${expression})`)) return; await delay(250); }
    throw new Error(`Timed out waiting for ${what}`);
  }
  async type(text) { await this.send('Input.insertText', { text }); await delay(80); }
  /** Types each character as a key press, so the page's keydown listeners see every key, a space included. */
  async typeKeys(text) {
    for (const key of text) {
      const code = key === ' ' ? 'Space' : `Key${key.toUpperCase()}`;
      const windowsVirtualKeyCode = key.toUpperCase().charCodeAt(0);
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: key, windowsVirtualKeyCode });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    }
    await delay(80);
  }
  async press(key) {
    const codes = { Enter: 13, Backspace: 8, ArrowDown: 40, ArrowUp: 38, Escape: 27, Tab: 9 };
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: codes[key], ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
    }
    await delay(120);
  }
  /** A real mouse click at the centre of the first element matching `selector` (hit-tested, unlike element.click()). */
  async click(selector, index = 0) {
    const box = await this.eval(`const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, ...box, button: 'left', clickCount: 1 });
    await delay(150);
  }
  async screenshot(name) {
    const { result } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(ARTIFACTS, `${name}.png`), Buffer.from(result.data, 'base64'));
  }
}


const FORM_HELPERS = `
  window.__e2e ??= {};
  __e2e.plugin = app.plugins.plugins[${JSON.stringify('PLUGIN_ID')}];
  __e2e.prompts = () => __e2e.plugin.views.getView().getActiveTab().controllers.inlinePrompts;
  __e2e.ask = form => { __e2e.result = undefined; __e2e.prompts().askForm('e2e-' + Date.now(), form).then(r => { __e2e.result = r; }); };
  __e2e.askLate = (form, id) => {
    __e2e.result = undefined; __e2e.formId = id; __e2e.sent = [];
    __e2e.late = { nativeCancel: new AbortController().signal, lifetime: new AbortController().signal, send: async message => { __e2e.sent.push(message); } };
    __e2e.prompts().askForm(id, form, undefined, __e2e.late).then(r => { __e2e.result = r; });
  };
  __e2e.continueLate = input => {
    __e2e.continued = undefined;
    const late = { nativeCancel: new AbortController().signal, lifetime: __e2e.late.lifetime, send: __e2e.late.send };
    __e2e.prompts().continueForm({ formId: __e2e.formId, input }, undefined, late).then(r => { __e2e.continued = r; }, e => { __e2e.continued = { error: e.message }; });
  };
  __e2e.focusView = () => { const v = __e2e.plugin.views.getView(); app.workspace.setActiveLeaf(app.workspace.getLeavesOfType(v.getViewType())[0], { focus: true }); };
`;

async function cancelOpenForm(page) {
  await page.eval(`document.querySelector('.claudian-a2ui-form-button:not(.mod-cta)')?.click()`);
  await page.until(`!document.querySelector('.claudian-a2ui-form')`, 'form to close');
}

function checks(page) {
  const ask = async form => {
    await page.eval(`__e2e.ask(${JSON.stringify(form)})`);
    await page.until(`document.querySelector('.claudian-a2ui-form')`, 'form to render');
    await delay(800);
    assert.equal(await page.eval(`return document.querySelectorAll('.modal-container').length`), 0, 'a modal would take the real clicks');
  };
  const askLate = async form => {
    await page.eval(`__e2e.askLate(${JSON.stringify(form)}, 'e2e-req-' + Date.now())`);
    await page.until(`document.querySelector('.claudian-a2ui-form-ask')`, 'the ask box');
    await delay(800);
  };
  const REQUESTS_FORM = { title: 'Requests', allowRequests: true, components: [
    { id: 'root', component: 'Column', children: ['name', 'env'] },
    { id: 'name', component: 'TextField', label: 'Release name', value: { path: '/name' } },
    { id: 'env', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' }, options: [{ label: 'Staging', value: 'staging' }, { label: 'Prod', value: 'prod' }] },
  ], data: { env: ['staging'] } };
  return {
    async 'explained renders note and image embeds'() {
      await ask({ title: 'Embeds', components: [
        { id: 'root', component: 'Explained', child: 'ok', description: 'Context\n\n![[Design A]]\n\n![[red.png]]' },
        { id: 'ok', component: 'CheckBox', label: 'Read it', value: { path: '/ok' } },
      ] });
      const r = await page.eval(`const d = document.querySelector('.claudian-a2ui-explained-description');
        return { note: !!d.querySelector('.markdown-embed'), noteText: d.textContent.includes('Fast to build'), img: d.querySelector('img')?.naturalWidth ?? 0 };`);
      assert.deepEqual(r, { note: true, noteText: true, img: 160 });
      await page.screenshot('explained');
      await cancelOpenForm(page);
      return r;
    },
    async 'option cards select with a real click and submit their value'() {
      await ask({ title: 'Cards', components: [
        { id: 'root', component: 'ChoicePicker', label: 'Pick', value: { path: '/pick' }, options: [
          { label: 'Red', value: 'r', description: '![[red.png]]\nWarm' }, { label: 'Blue', value: 'b', description: '![[images/blue.png]]\nCool' }, { label: 'None', value: 'n' }] },
      ] });
      await page.click('.claudian-a2ui-option-card', 1);
      const selected = await page.eval(`return [...document.querySelectorAll('.claudian-a2ui-option-card')].map(c => c.classList.contains('is-selected'))`);
      assert.deepEqual(selected, [false, true, false]);
      await page.screenshot('cards');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { pick: ['b'] } });
      return result;
    },
    async 'a tall form scrolls inside itself and keeps its buttons on screen'() {
      const components = [{ id: 'root', component: 'Column', children: ['e1', 'e2', 'e3'] }];
      for (const i of [1, 2, 3]) {
        components.push({ id: `e${i}`, component: 'Explained', child: `p${i}`, description: '![[Design A]]\n\n![[red.png]]' });
        components.push({ id: `p${i}`, component: 'ChoicePicker', label: `Q${i}`, value: { path: `/p${i}` }, options: [
          { label: 'A', value: 'a', description: '![[blue.png]]' }, { label: 'B', value: 'b', description: '![[red.png]]' }] });
      }
      await ask({ title: 'Tall', components });
      const r = await page.eval(`const f = document.querySelector('.claudian-a2ui-form'), b = document.querySelector('.claudian-a2ui-form-body');
        const s = document.querySelector('.claudian-a2ui-form-button.mod-cta').getBoundingClientRect();
        return { formRatio: f.getBoundingClientRect().height / innerHeight, bodyScrolls: b.scrollHeight > b.clientHeight, submitOnScreen: s.top >= 0 && s.bottom <= innerHeight };`);
      assert.ok(r.formRatio <= 0.61, `form takes ${r.formRatio} of the window`);
      assert.equal(r.bodyScrolls, true);
      assert.equal(r.submitOnScreen, true);
      await page.screenshot('tall');
      await cancelOpenForm(page);
      return r;
    },
    async 'a huge embedded note is capped and scrolls in place'() {
      await ask({ title: 'Huge', components: [
        { id: 'root', component: 'Explained', child: 'ok', description: '![[Huge]]' },
        { id: 'ok', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
      ] });
      const r = await page.eval(`const e = document.querySelector('.claudian-a2ui-form .markdown-embed'), c = e.querySelector('.markdown-embed-content');
        return { height: Math.round(e.getBoundingClientRect().height), scrolls: c.scrollHeight > c.clientHeight };`);
      assert.ok(r.height <= 360, `embed is ${r.height}px tall`);
      assert.equal(r.scrolls, true);
      await cancelOpenForm(page);
      return r;
    },
    async 'tag picker completes, creates, stacks and submits with real keys'() {
      await ask({ title: 'Tags', components: [{ id: 'root', component: 'TagPicker', label: 'Tags', value: { path: '/tags' }, suggestions: [
        { value: 'bug-report', description: 'Main topic', recommended: true }, { value: 'beads', description: 'Mentions beads' }] }] });
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-tags input').focus()`);
      await page.type('pas');
      const options = await page.eval(`return [...document.querySelectorAll('.claudian-a2ui-tags [role=option]')].map(o => o.textContent.replace(/\\s+/g, ' ').trim())`);
      assert.match(options[0], /^#paseo/);
      assert.ok(options.some(o => /#pas$/.test(o)), 'offers to create the typed tag');
      await page.press('Enter');
      await page.type('#obsidian'); await page.press('Enter');
      await page.type('brand new'); await page.press('Enter');
      const badges = () => page.eval(`return [...document.querySelectorAll('.claudian-a2ui-tag > span:first-child')].map(b => b.textContent)`);
      assert.deepEqual(await badges(), ['#paseo', '#Obsidian', '#brand-new']);
      const stacked = () => page.eval(`return document.querySelector('.claudian-a2ui-tags-box').classList.contains('is-stacked')`);
      assert.equal(await stacked(), false);
      await page.click('.claudian-a2ui-tag-suggestion', 0);
      assert.equal(await stacked(), true);
      const field = await page.eval(`const box = document.querySelector('.claudian-a2ui-tags-box'), i = box.querySelector('input');
        return { ratio: i.getBoundingClientRect().width / box.getBoundingClientRect().width };`);
      assert.ok(field.ratio > 0.9, `field is ${field.ratio} of the box`);
      await page.screenshot('tags');
      await page.eval(`document.querySelector('.claudian-a2ui-tags input').focus()`);
      await page.press('Backspace');
      assert.deepEqual(await badges(), ['#paseo', '#Obsidian', '#brand-new']);
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { tags: ['paseo', 'Obsidian', 'brand-new'] } });
      return result;
    },
    async 'a list adds and removes rows with real clicks and submits them in order'() {
      await ask({ title: 'Atoms', components: [
        { id: 'root', component: 'List', addLabel: 'Add an Atom', children: { componentId: 'row', path: '/atoms' } },
        { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } },
      ] });
      await page.eval(`__e2e.focusView()`);
      const rows = () => page.eval(`return document.querySelectorAll('.claudian-a2ui-list-row').length`);
      await page.click('.claudian-a2ui-list-actions .claudian-a2ui-form-button');
      await page.click('.claudian-a2ui-list-actions .claudian-a2ui-form-button');
      assert.equal(await rows(), 2);
      assert.equal(await page.eval(`return document.activeElement === document.querySelectorAll('.claudian-a2ui-list-row input')[1]`), true, 'Add focuses the new row');
      await page.eval(`document.querySelectorAll('.claudian-a2ui-list-row input')[0].focus()`);
      await page.type('Decision');
      await page.eval(`document.querySelectorAll('.claudian-a2ui-list-row input')[1].focus()`);
      await page.type('Finding');
      await page.click('.claudian-a2ui-list-remove', 0);
      assert.equal(await rows(), 1);
      assert.equal(await page.eval(`return document.activeElement.value`), 'Finding', 'Remove focuses the row that moved up');
      await page.screenshot('list');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { atoms: [{ type: 'Finding' }] } });
      return result;
    },
    async 'a field suggestion stays out of the field until Use writes it in with a real click'() {
      await ask({ title: 'Suggest', components: [
        { id: 'root', component: 'TextField', label: 'Summary', variant: 'longText', value: { path: '/summary' },
          suggestions: [{ value: 'Line one\nLine two', description: 'Covers both points' }] },
      ] });
      const shown = await page.eval(`return { value: document.querySelector('.claudian-a2ui-input').value,
        suggestion: document.querySelector('.claudian-a2ui-suggestion-value').textContent, reason: document.querySelector('.claudian-a2ui-suggestion-reason').textContent };`);
      assert.deepEqual(shown, { value: '', suggestion: 'Line one\nLine two', reason: 'Covers both points' });
      await page.screenshot('suggestion');
      await page.click('.claudian-a2ui-suggestion-use');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-input').value`), 'Line one\nLine two');
      assert.equal(await page.eval(`return document.activeElement === document.querySelector('.claudian-a2ui-input')`), true, 'Use focuses the field');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { summary: 'Line one\nLine two' } });
      return result;
    },
    async 'a suggested option is badged and unchecked until a real click chooses it'() {
      await ask({ title: 'Env', components: [
        { id: 'root', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' }, options: [
          { label: 'Staging', value: 'staging', description: 'Safe default', suggested: true }, { label: 'Prod', value: 'prod', description: 'Live traffic' }] },
      ] });
      const before = await page.eval(`return { checked: [...document.querySelectorAll('.claudian-a2ui-option-card input')].map(i => i.checked),
        badges: document.querySelectorAll('.claudian-a2ui-suggested-badge').length };`);
      assert.deepEqual(before, { checked: [false, false], badges: 1 });
      await page.screenshot('suggested-option');
      await page.click('.claudian-a2ui-option-card', 0);
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { env: ['staging'] } });
      return result;
    },
    async 'note picker completes in its folder, takes a typed name with a space, refuses a missing one and submits both'() {
      await ask({ title: 'Notes', components: [{ id: 'root', component: 'NotePicker', label: 'Sources', value: { path: '/sources' }, folder: 'notes/', suggestions: [
        { value: 'notes/Design A.md', description: 'The design under review', recommended: true }, { value: 'notes/Gone.md', description: 'Deleted' }] }] });
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-tags input').focus()`);
      const listed = () => page.eval(`return [...document.querySelectorAll('.claudian-a2ui-tags [role=option]')].map(o => o.textContent.replace(/\\s+/g, ' ').trim())`);
      const badgeCount = () => page.eval(`return document.querySelectorAll('.claudian-a2ui-tag').length`);
      await page.type('red');
      assert.deepEqual(await listed(), [], 'the folder limit hides images/red.png');
      for (let i = 0; i < 3; i++) await page.press('Backspace');
      await page.type('huge');
      assert.match((await listed())[0], /Huge/);
      await page.press('Enter');
      const expanded = () => page.eval(`return document.querySelector('.claudian-a2ui-tags input').getAttribute('aria-expanded')`);
      await page.type('de');
      assert.equal(await expanded(), 'true');
      await page.press('Escape');
      assert.equal(await expanded(), 'false', 'Escape closes the note list first');
      assert.equal(await page.eval(`return !!document.querySelector('.claudian-a2ui-form')`), true);
      // Real key presses: the space must reach the input and the name must complete to the note.
      for (let i = 0; i < 2; i++) await page.press('Backspace');
      await page.typeKeys('Design A');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-tags input').value`), 'Design A', 'the space is typed');
      assert.match((await listed())[0], /Design A/);
      await page.press('Enter');
      assert.equal(await badgeCount(), 2, 'Enter adds the typed note');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-tag-suggestion').getAttribute('aria-checked')`), 'true', 'the suggestion for it shows as chosen');
      // A suggestion the vault lacks is not offered, and Enter on its name only says so.
      await page.typeKeys('Gone');
      assert.deepEqual(await listed(), [], 'the missing suggestion is not listed');
      await page.press('Enter');
      assert.equal(await badgeCount(), 2, 'Enter on the missing name adds nothing');
      for (let i = 0; i < 4; i++) await page.press('Backspace');
      await page.click('.claudian-a2ui-tag-suggestion', 1);
      assert.equal(await badgeCount(), 2, 'the missing suggestion is not added');
      await page.screenshot('notes');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { sources: ['notes/Huge.md', 'notes/Design A.md'] } });
      return result;
    },
    async 'a number input keeps the values the number rule accepts and drops the rest'() {
      // The rule in askFormSpec and AskFormSurface is the HTML number grammar plus finite as a double; the browser decides what an input keeps.
      const kept = await page.eval(`const input = document.createElement('input'); input.type = 'number'; document.body.append(input);
        const out = { kept: [], dropped: [] };
        for (const value of ['12', '-3.5', '1e3', '.5', '2E-4', '1e308', '', 'about 5', '5.', '+5', ' 5', '1,000', 'Infinity', '1e309']) {
          input.value = value;
          (input.value === value ? out.kept : out.dropped).push(value);
        }
        input.remove(); return out;`);
      assert.deepEqual(kept, { kept: ['12', '-3.5', '1e3', '.5', '2E-4', '1e308', ''], dropped: ['about 5', '5.', '+5', ' 5', '1,000', 'Infinity', '1e309'] });
      return kept;
    },
    async 'enter takes a typed note name after the list closed on blur'() {
      await ask({ title: 'Closed', components: [{ id: 'root', component: 'NotePicker', label: 'Sources', value: { path: '/sources' }, folder: 'notes/', suggestions: [] }] });
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-tags input').focus()`);
      await page.typeKeys('Design A');
      await page.eval(`document.querySelector('.claudian-a2ui-tags input').blur()`);
      await page.eval(`document.querySelector('.claudian-a2ui-tags input').focus()`);
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-tags input').getAttribute('aria-expanded')`), 'false', 'the list is closed');
      await page.press('Enter');
      assert.equal(await page.eval(`return document.querySelectorAll('.claudian-a2ui-tag').length`), 1, 'Enter adds the note the name stands for');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-note-missing') === null`), true, 'the badge is not marked missing');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.result', 'submit result');
      const result = await page.eval('return __e2e.result');
      assert.deepEqual(result, { status: 'submitted', values: { sources: ['notes/Design A.md'] } });
      return result;
    },
    async 'a request keeps the form open, a continuation adds a suggestion, and submit returns the values'() {
      await askLate(REQUESTS_FORM);
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-input').focus()`);
      await page.type('orca');
      await page.eval(`document.querySelector('.claudian-a2ui-form-ask textarea').focus()`);
      await page.type('Why this name?');
      await page.click('.claudian-a2ui-form-ask .claudian-a2ui-form-button');
      await page.until('__e2e.result', 'the request result');
      const request = await page.eval('return __e2e.result');
      assert.equal(request.status, 'request');
      assert.equal(request.request, 'Why this name?');
      assert.equal(request.values.name, 'orca');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-input').value`), 'orca', 'the form keeps what was typed');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-form-ask textarea').value`), '', 'the ask box empties once asked');
      assert.match(await page.eval(`return __e2e.prompts().continueForm({ formId: 'form:nope', input: {} }).then(() => 'resolved', e => e.message)`), /No open form "form:nope"/);
      await page.screenshot('request');
      await page.eval(`__e2e.continueLate({ update: [{ id: 'name', suggestions: [{ value: 'orca-lab', description: 'From the note' }] }], reply: 'Added one suggestion.' })`);
      await page.until(`document.querySelector('.claudian-a2ui-suggestion-value')?.textContent === 'orca-lab'`, 'the continued suggestion');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-form-reply')?.textContent`), 'Added one suggestion.');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-input').value`), 'orca', 'the continuation keeps the typed value');
      await page.click('.claudian-a2ui-suggestion-use');
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-input').value`), 'orca-lab');
      await page.screenshot('continued');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.continued', 'the continuation result');
      const result = await page.eval('return __e2e.continued');
      assert.deepEqual(result, { status: 'submitted', values: { name: 'orca-lab', env: ['staging'] } });
      assert.deepEqual(await page.eval('return __e2e.sent'), [], 'a submit on an attached form is not sent as a message');
      return result;
    },
    async 'a waiting form sends an ask as a request message and its submit as the answer'() {
      await askLate(REQUESTS_FORM);
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-input').focus()`);
      await page.type('Draft');
      await page.eval(`document.querySelector('.claudian-a2ui-form-ask textarea').focus()`);
      await page.type('First question');
      await page.click('.claudian-a2ui-form-ask .claudian-a2ui-form-button');
      await page.until('__e2e.result', 'the first request');
      await page.until(`!document.querySelector('.claudian-a2ui-form-note').hidden`, 'the awaiting note');
      await page.eval(`document.querySelector('.claudian-a2ui-form-ask textarea').focus()`);
      await page.type('Second question');
      await page.click('.claudian-a2ui-form-ask .claudian-a2ui-form-button');
      await page.until('__e2e.sent.length === 1', 'the request message');
      const [message] = await page.eval('return __e2e.sent');
      assert.deepEqual({ kind: message.kind, formId: message.formId, request: message.request, title: message.title },
        { kind: 'request', formId: await page.eval('return __e2e.formId'), request: 'Second question', title: 'Requests' });
      assert.equal(await page.eval(`return document.querySelector('.claudian-a2ui-input').value`), 'Draft', 'the waiting form keeps what was typed');
      await page.click('.claudian-a2ui-form-button.mod-cta');
      await page.until('__e2e.sent.length === 2', 'the answer message');
      await page.until(`!document.querySelector('.claudian-a2ui-form')`, 'the form to close after its answer is sent');
      const sent = await page.eval('return __e2e.sent');
      assert.deepEqual(sent[1], { kind: 'answer', title: 'Requests', values: { name: 'Draft', env: ['staging'] } });
      return sent[1];
    },
    async 'escape closes the tag list first, then cancels the form'() {
      await ask({ title: 'Escape', components: [{ id: 'root', component: 'TagPicker', value: { path: '/tags' } }] });
      await page.eval(`__e2e.focusView(); document.querySelector('.claudian-a2ui-tags input').focus()`);
      await page.type('ag');
      const expanded = () => page.eval(`return document.querySelector('.claudian-a2ui-tags input').getAttribute('aria-expanded')`);
      assert.equal(await expanded(), 'true');
      await page.press('Escape');
      assert.equal(await expanded(), 'false');
      assert.equal(await page.eval(`return !!document.querySelector('.claudian-a2ui-form')`), true);
      await page.press('Escape');
      await page.until('__e2e.result', 'cancel result');
      assert.deepEqual(await page.eval('return __e2e.result'), { status: 'cancelled' });
    },
  };
}


async function main() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  if (!flag('--no-build')) execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  mkdirSync(ARTIFACTS, { recursive: true });
  const work = mkdtempSync(path.join(tmpdir(), 'claudian-a2ui-e2e-'));
  const vault = path.join(work, 'vault');
  const configHome = path.join(work, 'config');
  createVault(vault, manifest.id);
  mkdirSync(path.join(configHome, 'obsidian'), { recursive: true });
  writeFileSync(path.join(configHome, 'obsidian/obsidian.json'), JSON.stringify({ vaults: { a2uie2e: { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }));

  const env = { ...process.env, XDG_CONFIG_HOME: configHome, ELECTRON_OZONE_PLATFORM_HINT: 'x11' };
  delete env.WAYLAND_DISPLAY;
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1280x900x24', 'obsidian', '--ozone-platform=x11', `--remote-debugging-port=${PORT}`],
    { env, detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
  process.on('SIGINT', () => { stop(); process.exit(130); });

  const results = [];
  try {
    const page = await Page.connect();
    await page.until(`window.app?.vault?.adapter?.basePath === ${JSON.stringify(vault)}`, 'the temporary vault');
    // A fresh vault asks whether to trust its author and starts in restricted mode. Answer the
    // dialog, which would otherwise swallow the first real click, then load the pre-enabled plugin.
    await page.until(`document.querySelector('.modal-container.mod-confirmation')`, 'the trust dialog');
    await page.eval(`document.querySelector('.modal-container.mod-confirmation button:not(.mod-cancel)').click()`);
    await page.until(`!document.querySelector('.modal-container')`, 'the trust dialog to close');
    await page.eval(`await app.plugins.setEnable(true); await app.plugins.enablePlugin(${JSON.stringify(manifest.id)});`);
    await page.until(`app.plugins.plugins[${JSON.stringify(manifest.id)}]`, 'the plugin to load', 60_000);
    await page.until(`Object.keys(app.metadataCache.getTags()).length >= 6`, 'the vault tag index');
    await page.eval(FORM_HELPERS.replace('PLUGIN_ID', manifest.id) + `await __e2e.plugin.views.activateView();`);
    await page.until(`__e2e.plugin.views.getView()?.getActiveTab()`, 'the chat view');
    for (const [name, run] of Object.entries(checks(page))) {
      const started = Date.now();
      try {
        const detail = await run();
        results.push({ name, ok: true, ms: Date.now() - started, ...(detail ? { detail } : {}) });
      } catch (error) {
        results.push({ name, ok: false, error: error.message });
        await page.screenshot(`failed-${results.length}`).catch(() => {});
        await page.eval(`document.querySelector('.claudian-a2ui-form-button:not(.mod-cta)')?.click()`).catch(() => {});
      }
    }
  } finally {
    stop();
    await delay(500);
    if (!flag('--keep')) rmSync(work, { recursive: true, force: true });
  }
  writeFileSync(path.join(ARTIFACTS, 'results.json'), JSON.stringify(results, null, 2));
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.error}`}`);
  console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed · artifacts: ${ARTIFACTS}`);
  process.exitCode = results.every(r => r.ok) ? 0 : 1;
}

await main();
