import { GlassNavigation } from './glassNavigation';

/** One trigger opens a keyboard-accessible downward menu. Returns its document cleanup. */
export function wealthMenu(root: HTMLElement, label: string, selected: string, options: Array<{ value: string; label: string }>, choose: (value: string) => void): () => void {
	const details = root.createEl('details', { cls: 'rpg-wealth-menu' });
	const summary = details.createEl('summary', { text: options.find(option => option.value === selected)?.label ?? selected, attr: { role: 'button', 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false' } });
	const menu = details.createDiv({ cls: 'rpg-wealth-menu-options', attr: { role: 'menu', 'aria-label': label } });
	const buttons = options.map(option => {
		const button = menu.createEl('button', { text: option.label, attr: { type: 'button', role: 'menuitemradio', 'aria-checked': String(option.value === selected) } });
		button.addEventListener('pointerdown', event => { event.preventDefault(); });
		button.addEventListener('click', () => {
			details.open = false;
			summary.textContent = option.label;
			for (const item of buttons) item.setAttribute('aria-checked', String(item === button));
			summary.focus({ preventScroll: true });
			choose(option.value);
		});
		return button;
	});
	let picker: GlassNavigation | undefined;
	const toggle = () => {
		summary.setAttribute('aria-expanded', String(details.open));
		if (!details.open || !buttons.length) return;
		picker ??= new GlassNavigation(menu, 'menu');
		picker.sync(true);
	};
	details.addEventListener('toggle', toggle);
	details.addEventListener('focusout', event => {
		if (event.relatedTarget && !details.contains(event.relatedTarget as Node)) details.open = false;
	});
	details.addEventListener('keydown', event => {
		if (event.key === 'Escape' && details.open) { event.preventDefault(); event.stopPropagation(); details.open = false; summary.focus({ preventScroll: true }); }
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault(); details.open = true;
			const index = buttons.indexOf(root.ownerDocument.activeElement as HTMLButtonElement);
			const next = index < 0 ? event.key === 'ArrowDown' ? 0 : buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
			const target = buttons[next];
			target?.focus({ preventScroll: true });
			if (target) {
				const top = target.offsetTop;
				if (top < menu.scrollTop) menu.scrollTop = top;
				else if (top + target.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = top + target.offsetHeight - menu.clientHeight;
			}
		}
	});
	const outside = (event: PointerEvent) => { if (!event.composedPath().includes(details)) details.open = false; };
	let doc = root.ownerDocument;
	doc.addEventListener('pointerdown', outside);
	const unwatch = details.onWindowMigrated?.(win => {
		doc.removeEventListener('pointerdown', outside);
		doc = win.document;
		doc.addEventListener('pointerdown', outside);
		details.open = false;
	});
	return () => {
		unwatch?.();
		doc.removeEventListener('pointerdown', outside);
		details.removeEventListener('toggle', toggle);
		picker?.dispose();
	};
}
