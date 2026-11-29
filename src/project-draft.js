import { decodeProject, encodeProject } from './project.js';
import { SLOT_COUNT } from './project-slots.js';

const DRAFT_KEY = '2027particles.draft.v1';

export function mountProjectDraft(captureProject, currentSlot, restoreProject) {
  const panels = Array.from(document.querySelectorAll('.inspector details[data-panel]'));
  let lastSaved;
  let inputTimer;

  function save() {
    clearTimeout(inputTimer);
    try {
      const contents = JSON.stringify({
        project: encodeProject(captureProject(), 0),
        slot: currentSlot(),
        panels: Object.fromEntries(panels.map(panel => [panel.dataset.panel, panel.open])),
      });
      if (contents === lastSaved) return;
      localStorage.setItem(DRAFT_KEY, contents);
      lastSaved = contents;
    } catch {
      // The editor and project files still work if browser storage is unavailable.
    }
  }

  function restore(sharedProject) {
    let draft;
    try {
      lastSaved = localStorage.getItem(DRAFT_KEY);
      draft = JSON.parse(lastSaved);
    } catch {
      // Fall back to the last loaded slot if the saved draft cannot be read.
    }
    for (const panel of panels) {
      const open = draft?.panels?.[panel.dataset.panel];
      if (typeof open === 'boolean') panel.open = open;
    }
    if (sharedProject) {
      restoreProject(sharedProject);
      return true;
    }
    if (!draft) return false;
    let project;
    try {
      project = decodeProject(draft.project);
    } catch {
      return false;
    }
    const slot = draft.slot;
    const validSlot = Number.isInteger(slot?.index) && slot.index >= 0 && slot.index < SLOT_COUNT &&
      typeof slot.name === 'string' && slot.name.trim();
    restoreProject(project, validSlot ? { index: slot.index, name: slot.name } : null);
    return true;
  }

  function start() {
    save();
    setInterval(() => { if (!document.hidden) save(); }, 1000);
    // Save completed edits promptly, even when the browser exits without pagehide.
    document.addEventListener('input', () => {
      clearTimeout(inputTimer);
      inputTimer = setTimeout(save, 120);
    });
    for (const event of ['change', 'click', 'keydown']) document.addEventListener(event, save);
    for (const panel of panels) panel.addEventListener('toggle', save);
    document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
    window.addEventListener('pagehide', save);
  }

  return { restore, save, start };
}
