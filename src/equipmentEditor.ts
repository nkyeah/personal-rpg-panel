import { BILLING_LABELS, CURRENCIES, KIND_LABELS, validateDraft } from './equipment';
import type { EquipmentDraft, EquipmentItem } from './equipment';

interface EquipmentEditorOptions {
	draft: EquipmentDraft;
	editing: boolean;
	busy: boolean;
	source?: EquipmentItem['source'];
	detailsOpen?: boolean;
	onDetailsToggle?: (open: boolean) => void;
	duplicate?: (draft: EquipmentDraft) => boolean;
	onCancel: () => void;
	onSave: () => void;
}

/** Edits the owner's draft in place. The form itself never writes to the vault. */
export function renderEquipmentEditor(root: HTMLElement, options: EquipmentEditorOptions): HTMLFormElement {
	const { draft, busy } = options;
	const form = root.createEl('form', { cls: 'rpg-equip-editor rpg-gear-form', attr: { 'aria-busy': String(busy) } });
	form.noValidate = true; // Expand a collapsed section before reporting a field error.
	form.createSpan({ cls: 'rpg-kicker', text: 'EQUIPMENT / INVENTORY' });
	form.createEl('h3', { text: options.editing ? 'Edit equipment' : options.source ? 'Review equipment' : 'New equipment' });
	form.createEl('p', { cls: 'rpg-gear-lead', text: options.editing ? 'Update the item in your inventory.' : 'A name is all you need to add an item to your inventory.' });
	const basic = form.createDiv({ cls: 'rpg-equip-fields rpg-gear-basics' });
	type TextKey = 'name' | 'category' | 'amount' | 'purchasedOn' | 'renewsOn' | 'notes';
	function textField(parent: HTMLElement, key: TextKey, title: string, type = 'text') {
		const label = parent.createEl('label', { text: title });
		const el = label.createEl('input', { attr: { type, name: key, 'aria-label': title } });
		el.value = draft[key]; el.disabled = busy;
		el.addEventListener('input', () => { draft[key] = el.value; });
		return { label, el };
	}
	function selectField(parent: HTMLElement, key: 'kind' | 'billing' | 'currency', title: string, choices: Record<string, string>) {
		const label = parent.createEl('label', { text: title });
		const el = label.createEl('select', { attr: { name: key, 'aria-label': title } });
		for (const [value, text] of Object.entries(choices)) el.createEl('option', { value, text });
		el.value = draft[key]; el.disabled = busy;
		el.addEventListener('change', () => Object.assign(draft, { [key]: el.value }));
		return { label, el };
	}
	const name = textField(basic, 'name', 'Name').el;
	name.required = true; name.maxLength = 100; name.placeholder = 'Studio headphones';
	const kind = selectField(basic, 'kind', 'Type', KIND_LABELS).el;
	const category = textField(basic, 'category', 'Category').el;
	category.maxLength = 60; category.placeholder = 'Optional';
	const duplicate = form.createEl('p', { cls: 'rpg-gear-warning', attr: { role: 'status' } });
	const checkName = () => {
		duplicate.hidden = !(draft.name.trim() && options.duplicate?.(draft));
		duplicate.textContent = duplicate.hidden ? '' : 'An item with this name and type already exists. Save only if this is a separate item.';
	};
	name.addEventListener('input', checkName); kind.addEventListener('change', checkName); checkName();
	const details = form.createEl('details', { cls: 'rpg-gear-details' });
	const summary = details.createEl('summary', { text: 'Item details' });
	summary.createSpan({ text: 'Cost, dates and notes' });
	details.open = options.detailsOpen ?? Boolean(draft.notes || draft.purchasedOn || draft.renewsOn || draft.amount || draft.billing !== 'none');
	details.addEventListener('toggle', () => { if (form.isConnected) options.onDetailsToggle?.(details.open); });
	const extra = details.createDiv({ cls: 'rpg-equip-fields rpg-gear-optional' });
	const billing = selectField(extra, 'billing', 'Billing cycle', BILLING_LABELS).el;
	const amount = textField(extra, 'amount', 'Amount (enter 0 if free)');
	amount.el.inputMode = 'decimal';
	const currency = selectField(extra, 'currency', 'Currency', Object.fromEntries(CURRENCIES.map(value => [value, value])));
	textField(extra, 'purchasedOn', 'Purchase / start date', 'date');
	const renewal = textField(extra, 'renewsOn', 'Next renewal date', 'date');
	const notesLabel = extra.createEl('label', { text: 'Notes', cls: 'rpg-gear-notes' });
	const notes = notesLabel.createEl('textarea', { attr: { name: 'notes', 'aria-label': 'Notes', rows: '2' } });
	notes.value = draft.notes; notes.maxLength = 4000; notes.disabled = busy;
	notes.addEventListener('input', () => { draft.notes = notes.value; });
	const billingWarning = details.createDiv({ cls: 'rpg-gear-warning' });
	const billingInfo = billingWarning.createEl('p', { attr: { role: 'status' } });
	const clear = billingWarning.createEl('button', { text: 'Clear unused billing details', attr: { type: 'button' } });
	clear.disabled = busy;
	const recurring = () => draft.billing === 'monthly' || draft.billing === 'yearly';
	const unused = () => [draft.billing === 'none' && draft.amount.trim() && 'amount', !recurring() && draft.renewsOn && 'renewal date'].filter(Boolean).join(' and ');
	const syncBilling = () => {
		const priced = draft.billing !== 'none';
		amount.label.hidden = currency.label.hidden = !priced; renewal.label.hidden = !recurring();
		amount.el.disabled = currency.el.disabled = busy || !priced;
		amount.el.required = priced; renewal.el.disabled = busy || !recurring();
		const fields = unused();
		billingWarning.hidden = !fields;
		billingInfo.textContent = fields ? `This billing cycle does not use the entered ${fields}. Change the cycle back to keep it, or clear it before saving.` : '';
	};
	billing.addEventListener('change', syncBilling); syncBilling();
	clear.addEventListener('click', () => {
		if (busy) return;
		if (draft.billing === 'none') draft.amount = amount.el.value = '';
		if (!recurring()) draft.renewsOn = renewal.el.value = '';
		syncBilling(); clearIssue(); billing.focus();
	});
	if (options.source) form.createEl('blockquote', { text: `Source evidence: ${options.source.evidence}` });
	const issue = form.createEl('p', { cls: 'rpg-gear-issue', attr: { role: 'alert', id: 'equipment-issue-' + crypto.randomUUID() } });
	let invalid: HTMLElement | undefined;
	function clearIssue() {
		invalid?.removeAttribute('aria-invalid'); invalid?.removeAttribute('aria-describedby'); invalid = undefined;
		issue.textContent = ''; issue.hidden = true;
	}
	function report(el: HTMLElement, message: string) {
		clearIssue();
		if (details.contains(el)) details.open = true;
		issue.textContent = message; issue.hidden = false;
		invalid = el; el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', issue.id); el.focus();
	}
	clearIssue();
	const revise = (event: Event) => { if (event.target === invalid) clearIssue(); };
	form.addEventListener('input', revise); form.addEventListener('change', revise);
	const actions = form.createDiv({ cls: 'rpg-equip-actions' });
	const save = actions.createEl('button', { cls: 'rpg-gear-save', text: 'Save equipment', attr: { type: 'submit' } });
	const cancel = actions.createEl('button', { text: 'Cancel editing', attr: { type: 'button' } });
	save.disabled = cancel.disabled = busy;
	cancel.addEventListener('click', options.onCancel);
	form.addEventListener('submit', event => {
		event.preventDefault();
		if (busy || !form.isConnected) return;
		if (!draft.name.trim() || draft.name.trim().length > 100) return report(name, 'Enter an item name (up to 100 characters).');
		if (unused()) return report(billing, 'Keep the previous billing cycle or clear the unused billing details.');
		// Mirrors the store constraints; map failures to a control without parsing error text.
		if (draft.billing !== 'none' && !/^\d{1,9}(?:\.\d{1,2})?$/.test(draft.amount.trim())) return report(amount.el, 'Enter a non-negative amount with up to nine digits and two decimals, or enter 0 if free.');
		if (draft.category.length > 60) return report(category, 'Keep the category within 60 characters.');
		if (draft.notes.length > 4000) return report(notes, 'Keep the notes within 4,000 characters.');
		for (const date of Array.from(form.querySelectorAll<HTMLInputElement>('input[type=date]'))) {
			if (!date.disabled && !date.validity.valid) return report(date, 'Enter a complete, valid date.');
		}
		try { validateDraft(draft); }
		catch (error) { return report(save, error instanceof Error ? error.message : 'Check the item details before saving.'); }
		clearIssue(); options.onSave();
	});
	return form;
}
