// @ts-check
// The switch, and the line that says which side the project is actually read from. The line is the important half: the switch says
// what a person asked for, the line says what happened, and when they disagree the line is the one that is true.
import { readSwitch, setSwitch, READ_SIDE } from './read-source.js';

/**
 * @param {{ doc: any, storage: any, t: (key: string, params?: any) => string, side: { side: string, reason: string, demoted?: boolean } }} options
 */
export function mountReadSide(options) {
  const { doc, storage, t, side } = options;
  if (!doc || typeof doc.createElement !== 'function') throw new Error('read-side-ui: a document is required');
  const host = doc.getElementById('setbox');
  if (!host) throw new Error('read-side-ui: the Settings tab is not in the page');

  // Settings is redrawn from scratch every time it is opened, so this is called after the redraw, not once at boot.
  const old = doc.getElementById('read-side');
  if (old && old.parentNode) old.parentNode.removeChild(old);

  const box = doc.createElement('div');
  box.id = 'read-side';
  box.className = 'read-side';

  const title = doc.createElement('div');
  title.className = 'read-side-title';
  title.textContent = t('shell.readSide.title');

  const label = doc.createElement('label');
  label.className = 'read-side-toggle';
  const input = doc.createElement('input');
  input.type = 'checkbox';
  input.id = 'read-side-switch';
  input.checked = readSwitch(storage);
  const span = doc.createElement('span');
  span.textContent = t('shell.readSide.toggle');
  label.appendChild(input);
  label.appendChild(span);

  const line = doc.createElement('div');
  line.id = 'read-side-line';
  line.className = 'read-side-line';

  // A statement of where the project is read from, never a warning: the demotion is the same sentence as the old side, with "now".
  const describe = () => {
    if (side.side === READ_SIDE.STORE) return t('shell.readSide.new');
    if (side.demoted) return t('shell.readSide.fallback');
    return t('shell.readSide.old');
  };
  line.textContent = describe();

  input.addEventListener('change', () => {
    if (!setSwitch(storage, !!input.checked)) {
      input.checked = readSwitch(storage);
      line.textContent = t('shell.readSide.notStored');
      return;
    }
    line.textContent = t('shell.readSide.nextOpen');
  });

  box.appendChild(title);
  box.appendChild(label);
  box.appendChild(line);
  host.appendChild(box);
  return { box, input, line, refresh: () => { line.textContent = describe(); } };
}
