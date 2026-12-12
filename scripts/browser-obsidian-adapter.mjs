// Test-only host adapter. Production bundles use the real Obsidian module.
Element.prototype.addClass = function (...names) { this.classList.add(...names); };
Element.prototype.removeClass = function (...names) { this.classList.remove(...names); };
Element.prototype.empty = function () { this.replaceChildren(); };
Element.prototype.createEl = function (tag, options = {}) {
  const el = document.createElement(tag);
  if (options.cls) el.className = options.cls;
  if (options.text) el.textContent = options.text;
  if (options.value) el.value = options.value;
  for (const [name, value] of Object.entries(options.attr ?? {})) el.setAttribute(name, value);
  this.append(el); return el;
};
Element.prototype.createDiv = function (options) { return this.createEl('div', options); };
Element.prototype.createSpan = function (options) { return this.createEl('span', options); };
export class ItemView {
  constructor(leaf) { this.contentEl = leaf.contentEl; this.app = {}; this.cleanups = []; }
  register(callback) { this.cleanups.push(callback); }
}
export class Plugin {}
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = document.querySelector('#app'); }
}
class InputComponent {
  constructor(inputEl) { this.inputEl = inputEl; }
  setPlaceholder(value) { this.inputEl.placeholder = value; return this; }
  setValue(value) { if (this.inputEl.type === 'checkbox') this.inputEl.checked = value; else this.inputEl.value = value; return this; }
  onChange(callback) { this.inputEl.addEventListener('input', () => callback(this.inputEl.type === 'checkbox' ? this.inputEl.checked : this.inputEl.value)); return this; }
  addOptions(options) { for (const [value, text] of Object.entries(options)) this.inputEl.createEl('option', { value, text }); return this; }
}
class ButtonComponent {
  constructor(buttonEl) { this.buttonEl = buttonEl; }
  setButtonText(text) { this.buttonEl.textContent = text; return this; }
  setDisabled(value) { this.buttonEl.disabled = value; return this; }
  setCta() { this.buttonEl.classList.add('mod-cta'); return this; }
  setTooltip(value) { this.buttonEl.title = value; return this; }
  onClick(callback) { this.buttonEl.addEventListener('click', callback); return this; }
}
let fieldId = 0;
export class Setting {
  constructor(container) {
    this.settingEl = container.createDiv({ cls: 'setting-item' });
    const info = this.settingEl.createDiv({ cls: 'setting-item-info' });
    this.nameEl = info.createDiv({ cls: 'setting-item-name' });
    this.nameEl.id = `setting-${++fieldId}`;
    this.descEl = info.createDiv({ cls: 'setting-item-description' });
    this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
  }
  setName(value) { this.nameEl.textContent = value; return this; }
  setDesc(value) { this.descEl.textContent = value; return this; }
  setHeading() { this.settingEl.classList.add('setting-item-heading'); this.nameEl.setAttribute('role', 'heading'); this.nameEl.setAttribute('aria-level', '2'); return this; }
  addInput(tag, type, callback) { const input = this.controlEl.createEl(tag, { attr: { 'aria-labelledby': this.nameEl.id } }); if (type) input.type = type; callback(new InputComponent(input)); return this; }
  addText(callback) { return this.addInput('input', 'text', callback); }
  addTextArea(callback) { return this.addInput('textarea', '', callback); }
  addToggle(callback) { return this.addInput('input', 'checkbox', callback); }
  addDropdown(callback) { return this.addInput('select', '', callback); }
  addButton(callback) { callback(new ButtonComponent(this.controlEl.createEl('button', { attr: { type: 'button' } }))); return this; }
}
export class TAbstractFile {}
export class TFile extends TAbstractFile {}
export class WorkspaceLeaf {}
export class App {}
export class Notice { constructor(message) { window.rpgNotices ??= []; window.rpgNotices.push(message); } }
export const normalizePath = value => value;
export const requestUrl = options => { if (window.rpgMockRequest) return window.rpgMockRequest(options); throw new Error('Network API is forbidden in UI tests'); };

// Preserve the footprint of native icons when checking narrow panes.
const paths = {
  'list-filter':'M3 6H21M6 12H18M10 18H14',
  'rotate-ccw':'M3 4V10H9M3 10A9 9 0 1 1 4 17',
  'search':'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0M15 15l6 6',
  'arrow-up-right':'M5 19L19 5M5 5H19V19',
  'pencil':'M4 16L16 4L20 8L8 20H4ZM14 6L18 10',
  'check':'M4 12L10 18L20 6'
};
export function setIcon(el, name) {
  if (!el?.dataset) return;
  el.dataset.icon = name;
  if (!paths[name]) return;
  const ns='http://www.w3.org/2000/svg', icon=el.ownerDocument.createElementNS(ns,'svg');
  const path=el.ownerDocument.createElementNS(ns,'path');
  path.setAttribute('d', paths[name]);
  for (const [key,value] of Object.entries({width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.6,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true})) icon.setAttribute(key,String(value));
  icon.append(path); el.replaceChildren(icon);
}
