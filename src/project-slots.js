import { MAX_FILE_BYTES, decodeProject, encodeProject } from './project.js';
import { emitterSettings } from './simulation.js';

export const SLOT_COUNT = 20;
const DATABASE_NAME = '2027particles';
const LEGACY_KEY = '2027particles.emitter-presets.v1';
const LAST_SLOT_KEY = '2027particles.last-opened-slot.v1';
const BACKUP_FORMAT = '2027-particles-slots';
const BACKUP_VERSION = 1;
const slotNumber = index => String(index + 1).padStart(2, '0');

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects');
      request.result.createObjectStore('names', { keyPath: 'index' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('This browser could not open project storage.'));
    request.onblocked = () => reject(new Error('Close other tabs of this editor to open project storage.'));
  });
}

function transaction(database, stores, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    const result = operation(tx);
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(new Error('This browser could not complete the project storage operation.'));
  });
}

async function readSlots(db) {
  const projects = new Map();
  const names = await transaction(db, ['projects', 'names'], 'readonly', tx => {
    const request = tx.objectStore('projects').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      projects.set(cursor.key, cursor.value);
      cursor.continue();
    };
    return tx.objectStore('names').getAll();
  });
  const namesByIndex = new Map(names.map(({ index, name }) => [index, name]));
  return Array.from(projects, ([index, project]) => ({
    index, name: namesByIndex.get(index) ?? `Project ${slotNumber(index)}`, project,
  }));
}

async function readBackup(file, maxNameLength) {
  if (file.size > SLOT_COUNT * MAX_FILE_BYTES + 4096) throw new Error('The slot backup is too large.');
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    throw new Error('Could not read the slot backup JSON.');
  }
  if (backup?.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION) {
    throw new Error('Unsupported 2027 Particles slot backup.');
  }
  if (!Array.isArray(backup.slots) || backup.slots.length < 1 || backup.slots.length > SLOT_COUNT) {
    throw new Error('The backup must contain between 1 and 20 saved slots.');
  }
  const indices = new Set();
  return backup.slots.map(entry => {
    const index = entry?.index;
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT || indices.has(index)) {
      throw new Error('The backup contains an invalid or duplicate slot number.');
    }
    indices.add(index);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || name.length > maxNameLength) throw new Error(`Invalid name for slot ${slotNumber(index)}.`);
    try {
      return { index, name, project: encodeProject(decodeProject(JSON.stringify(entry.project)), 0) };
    } catch (error) {
      throw new Error(`Slot ${slotNumber(index)} · ${error.message}`);
    }
  });
}

export function mountProjectSlots(dialog, open, captureProject, restoreProject, starterProject, onSlotNameChange, downloadBackup) {
  const select = dialog.querySelector('#project-slot');
  const name = dialog.querySelector('#project-slot-name');
  const rename = dialog.querySelector('#rename-slot');
  const load = dialog.querySelector('#load-slot');
  const save = dialog.querySelector('#save-slot');
  const exportSlots = dialog.querySelector('#export-slots');
  const importSlots = dialog.querySelector('#import-slots');
  const backupFile = dialog.querySelector('#slot-backup-file');
  const status = dialog.querySelector('#slot-status');
  const slotIndex = () => Number(select.value);
  const slotNames = new Map();
  const legacy = Array.from({ length: SLOT_COUNT }, (_, index) => {
    try {
      const value = JSON.parse(localStorage.getItem(`${LEGACY_KEY}.${slotNumber(index)}`));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const draft = structuredClone(starterProject);
      Object.assign(draft.emitters[0], emitterSettings(value));
      return decodeProject(encodeProject(draft));
    } catch {
      return null;
    }
  });
  let database;
  let busy = false;

  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function updateButtons() {
    const index = slotIndex();
    const savedName = slotNames.get(index);
    select.disabled = name.disabled = save.disabled = busy;
    exportSlots.disabled = importSlots.disabled = busy;
    load.disabled = busy || (!savedName && !legacy[index]);
    rename.disabled = busy || !savedName || !name.value.trim() || name.value.trim() === savedName;
    save.textContent = savedName || legacy[index] ? 'Overwrite' : 'Save';
  }

  function selectSlot() {
    name.value = slotNames.get(slotIndex()) ?? '';
    updateButtons();
  }

  function refresh(index) {
    select.replaceChildren(...Array.from({ length: SLOT_COUNT }, (_, slot) =>
      new Option(`${slotNumber(slot)} · ${slotNames.get(slot) ?? (legacy[slot] ? 'Old emitter preset' : 'Empty')}`,
        slot, false, slot === index)));
    selectSlot();
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    showStatus('');
    updateButtons();
    try {
      database ??= await connect();
      await operation(database);
    } catch (error) {
      showStatus(error.message);
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function readSlot(db, index) {
    const saved = await transaction(db, 'projects', 'readonly', tx => tx.objectStore('projects').get(index));
    return saved === undefined ? structuredClone(legacy[index]) : decodeProject(saved);
  }

  async function slotInfo(db, index) {
    const saved = await transaction(db, 'names', 'readonly', tx => tx.objectStore('names').get(index));
    return { index, name: saved?.name ?? `Project ${slotNumber(index)}` };
  }

  async function restoreLastSlot() {
    try {
      const value = localStorage.getItem(LAST_SLOT_KEY);
      const index = Number(value);
      if (!Number.isInteger(index) || String(index) !== value || index < 0 || index >= SLOT_COUNT) return false;
      database ??= await connect();
      const project = await readSlot(database, index);
      if (!project) return false;
      restoreProject(project, await slotInfo(database, index));
      refresh(index);
      return true;
    } catch {
      return false;
    }
  }

  open.addEventListener('click', () => {
    dialog.showModal();
    run(async db => {
      const names = await transaction(db, 'names', 'readonly', tx => tx.objectStore('names').getAll());
      slotNames.clear();
      names.forEach(({ index, name }) => slotNames.set(index, name));
      refresh(slotIndex());
    });
  });
  dialog.querySelector('#close-slots').addEventListener('click', () => dialog.close());
  select.addEventListener('change', () => {
    showStatus('');
    selectSlot();
  });
  name.addEventListener('input', updateButtons);

  exportSlots.addEventListener('click', () => run(async db => {
    const saved = await readSlots(db);
    if (!saved.length) throw new Error('There are no saved projects to export.');
    const slots = saved.map(({ index, name, project }) => ({ index, name, project: JSON.parse(project) }));
    downloadBackup(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, slots }) + '\n');
    showStatus(`Exported ${slots.length} saved ${slots.length === 1 ? 'slot' : 'slots'}.`);
  }));

  importSlots.addEventListener('click', () => backupFile.click());
  backupFile.addEventListener('change', () => {
    const file = backupFile.files[0];
    backupFile.value = '';
    if (!file) return;
    run(async db => {
      const slots = await readBackup(file, name.maxLength);
      const existing = new Set(await transaction(db, 'projects', 'readonly', tx => tx.objectStore('projects').getAllKeys()));
      if (!dialog.open) return;
      const conflicts = slots.filter(({ index }) => existing.has(index) || legacy[index]);
      if (conflicts.length) {
        const numbers = conflicts.map(({ index }) => slotNumber(index)).join(', ');
        if (!window.confirm(`Replace the saved ${conflicts.length === 1 ? 'project in slot' : 'projects in slots'} ${numbers}?`)) {
          showStatus('Import cancelled.');
          return;
        }
      }
      await transaction(db, ['projects', 'names'], 'readwrite', tx => {
        const projects = tx.objectStore('projects');
        const names = tx.objectStore('names');
        for (const { index, name, project } of slots) {
          if (existing.has(index)) projects.put(project, index);
          else projects.add(project, index); // Abort if another tab saves here before the import commits.
          names.put({ index, name });
        }
      });
      for (const { index, name } of slots) slotNames.set(index, name);
      refresh(slotIndex());
      showStatus(`Imported ${slots.length} saved ${slots.length === 1 ? 'slot' : 'slots'}.`);
    });
  });

  save.addEventListener('click', () => {
    const index = slotIndex();
    const slotName = name.value.trim() || `Project ${slotNumber(index)}`;
    const json = encodeProject(captureProject());
    run(async db => {
      await transaction(db, ['projects', 'names'], 'readwrite', tx => {
        tx.objectStore('projects').put(json, index);
        tx.objectStore('names').put({ index, name: slotName });
      });
      slotNames.set(index, slotName);
      refresh(index);
      onSlotNameChange({ index, name: slotName }, true);
      showStatus('Project saved.');
    });
  });

  rename.addEventListener('click', () => {
    const index = slotIndex();
    const slotName = name.value.trim();
    if (!slotNames.has(index) || !slotName) return;
    run(async db => {
      await transaction(db, 'names', 'readwrite', tx => tx.objectStore('names').put({ index, name: slotName }));
      slotNames.set(index, slotName);
      refresh(index);
      onSlotNameChange({ index, name: slotName }, false);
      showStatus('Slot renamed.');
    });
  });

  load.addEventListener('click', () => {
    const index = slotIndex();
    run(async db => {
      const project = await readSlot(db, index);
      if (!dialog.open) return;
      if (!project) throw new Error('This slot is empty.');
      const slot = await slotInfo(db, index);
      if (!dialog.open) return;
      restoreProject(project, slot);
      try {
        localStorage.setItem(LAST_SLOT_KEY, String(index));
      } catch {
        // Slot loading also works when the browser blocks localStorage.
      }
      dialog.close();
    });
  });

  refresh(0);
  return restoreLastSlot;
}
